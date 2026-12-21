import AppKit

/// Watches the bridge and provider catalogs while the menu bar app is running.
///
/// A single loop runs every check, so checks never overlap. It pauses during sleep.
@MainActor
final class BridgeMonitor: ObservableObject {
    /// Seconds between health checks, also the settling time after launch and wake.
    private static let healthInterval: TimeInterval = 60

    /// Seconds between provider discoveries, which launch the provider CLIs.
    private static let discoveryInterval: TimeInterval = 6 * 60 * 60

    /// Where the model baseline survives relaunches.
    private static let historyKey = "modelHistory"

    /// Where a reported outage survives relaunches, so reopening the app does not repeat it.
    private static let outageKey = "reportedOutage"

    /// New models waiting for the user to add or dismiss them.
    @Published private(set) var newModels: [DiscoveredModel]

    /// The latest catalog of each account that answered since the app opened.
    @Published private(set) var catalogs: [ModelCatalog] = []

    /// Whether provider catalogs are being read.
    @Published private(set) var isDiscovering = false

    /// Whether the bridge failed two checks in a row and has not been seen to recover.
    @Published private(set) var isUnresponsive = false

    /// Runs the read-only checks.
    private let bridge: BridgeMonitoring

    /// Delivers findings when the user allows notifications.
    private let notifier: BridgeNotifying

    /// Stores the model baseline.
    private let defaults: UserDefaults

    /// The provider models the user already knows about.
    private var history: ModelHistory {
        didSet { saveHistory(replacing: oldValue) }
    }

    /// Tracks consecutive failures and the outage already reported.
    private var outage: BridgeOutage {
        didSet {
            if outage.reported != oldValue.reported { defaults.set(outage.reported, forKey: Self.outageKey) }
            if outage.isOngoing != isUnresponsive { isUnresponsive = outage.isOngoing }
        }
    }

    /// Whether macOS has an outage notification it has not accepted or refused yet.
    private var submittingOutage = false

    /// New models no notification covers yet. One being submitted owns its models and returns them if it fails.
    private var unannounced: [DiscoveredModel] = []

    /// When discovery last ran, whether or not a provider answered.
    private var lastDiscovery: Date?

    /// The running loop, or nil while asleep or stopped.
    private var loop: Task<Void, Never>?

    /// Restores the model baseline without starting any check.
    init(
        bridge: BridgeMonitoring,
        notifier: BridgeNotifying,
        defaults: UserDefaults = .standard
    ) {
        self.bridge = bridge
        self.notifier = notifier
        self.defaults = defaults
        let saved = defaults.data(forKey: Self.historyKey).flatMap { try? JSONDecoder().decode(ModelHistory.self, from: $0) }
        history = saved ?? ModelHistory()
        outage = BridgeOutage(reported: defaults.bool(forKey: Self.outageKey))
        newModels = history.unseen
        bridge.healthObserver = { [weak self] in self?.observe($0) }
        bridge.serviceChangeObserver = { [weak self] in self?.outage.pause() }
    }

    /// Begins checking and follows sleep and wake until the app exits.
    func start() {
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(pause), name: NSWorkspace.willSleepNotification, object: nil)
        center.addObserver(self, selector: #selector(resume), name: NSWorkspace.didWakeNotification, object: nil)
        resume()
    }

    /// Cancels the loop and any check in progress. Its result is discarded.
    @objc func pause() {
        loop?.cancel()
        loop = nil
        outage.pause()
    }

    /// Restarts the loop, leaving the machine time to settle before the first check.
    @objc private func resume() {
        pause()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.healthInterval), clock: .suspending)
                if Task.isCancelled { return }
                await self?.check()
            }
        }
    }

    /// Runs the due checks once, in order.
    func check(at date: Date = Date()) async {
        await checkHealth()
        if Task.isCancelled { return }
        if isDiscoveryDue(at: date) { await discoverModels(at: date) }
        await announceModels()
    }

    /// Whether the provider catalogs are old enough to read again.
    private func isDiscoveryDue(at date: Date) -> Bool {
        guard let lastDiscovery else { return true }
        return date.timeIntervalSince(lastDiscovery) >= Self.discoveryInterval
    }

    /// Reads the provider catalogs now, for a user who is looking at them.
    ///
    /// - Returns: Whether any provider answered.
    func discoverNow() async -> Bool {
        await discoverModels(at: Date())
    }

    /// Hides models the user does not want to add.
    func dismissNewModels() {
        history.dismissUnseen()
    }

    /// Reports an outage once and withdraws the report when it ends.
    private func checkHealth() async {
        let episode = outage.episode
        let health = await bridge.checkHealth()
        if Task.isCancelled { return }
        // A user action that settled the outage meanwhile makes this result out of date.
        switch outage.record(episode == outage.episode ? health : .inconclusive) {
        case .began: await reportOutage()
        case .ended: notifier.clearOutage()
        case nil: break
        }
        history.removeUnseen(bridge.addedModels)
    }

    /// Notifies the user unless the outage ends or the user changes the service first.
    ///
    /// Withdraws a notification already handed to macOS only once the outage is known to have ended.
    /// Only one is submitted at a time, even across sleep, so a late answer cannot concern a later outage.
    private func reportOutage() async {
        let episode = outage.episode
        var submitted = false
        let accepted = await notifier.notifyOutage {
            if Task.isCancelled || submittingOutage || !outage.isConfirmed || outage.episode != episode { return false }
            submitted = true
            submittingOutage = true
            return true
        }
        if submitted { submittingOutage = false }
        guard accepted else { return }
        if !outage.markReported(episode) { notifier.clearOutage() }
    }

    /// Ends an outage that a user action resolved between checks.
    ///
    /// Failures seen this way are ignored, because only consecutive periodic checks may begin an outage.
    private func observe(_ health: BridgeHealth) {
        guard health == .responding || health == .notExpected else { return }
        if outage.record(health) == .ended { notifier.clearOutage() }
    }

    /// Compares provider catalogs with the baseline and queues additions to be announced together.
    ///
    /// Runs one discovery at a time, because each one launches every provider CLI.
    /// - Returns: Whether any provider answered.
    @discardableResult
    private func discoverModels(at date: Date) async -> Bool {
        if isDiscovering { return false }
        isDiscovering = true
        defer { isDiscovering = false }
        let catalogs = await bridge.readCatalogs()
        guard let catalogs, !Task.isCancelled else { return false }
        lastDiscovery = date
        let answered = Set(catalogs.map(\.account))
        self.catalogs = self.catalogs.filter { !answered.contains($0.account) } + catalogs
        unannounced += history.record(
            catalogs,
            added: bridge.addedModels
        )
        return !catalogs.isEmpty
    }

    /// Announces queued models the user has neither added nor dismissed by the time macOS gets the notification.
    ///
    /// They stay queued for a later check when this one is cancelled or cannot tell which models were added.
    /// Submitting them takes them off the queue at once, so a check that starts before macOS answers can
    /// neither announce them again nor lose the models it adds.
    private func announceModels() async {
        if unannounced.isEmpty { return }
        var submitted: [DiscoveredModel] = []
        let accepted = await notifier.notifyNewModels {
            if Task.isCancelled || !bridge.isModelListCurrent { return [] }
            let added = bridge.addedModels
            submitted = unannounced.filter { history.unseen.contains($0) && !added.contains($0.id) }
            unannounced = []
            return submitted
        }
        if !accepted { unannounced = submitted + unannounced }
    }

    /// Persists a changed baseline and refreshes the panel.
    private func saveHistory(replacing previous: ModelHistory) {
        guard history != previous else { return }
        newModels = history.unseen
        do {
            defaults.set(try JSONEncoder().encode(history), forKey: Self.historyKey)
        } catch {
            NSLog("Could not save the Codex Bridge model history: %@", error.localizedDescription)
        }
    }
}
