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

    /// Where a reported disconnection of Codex survives relaunches.
    private static let disconnectionKey = "reportedDisconnection"

    /// Where the accounts reported as signed out survive relaunches.
    private static let signedOutKey = "reportedSignedOutAccounts"

    /// New models waiting for the user to add or dismiss them.
    @Published private(set) var newModels: [DiscoveredModel]

    /// The latest catalog of each account that answered since the app opened.
    @Published private(set) var catalogs: [ModelCatalog] = []

    /// What the last check of each account found. Accounts that were not asked are missing.
    @Published private(set) var accountStates: [String: AccountState] = [:]

    /// Whether provider catalogs are being read.
    @Published private(set) var isDiscovering = false

    /// Accounts forgotten while a discovery runs, whose results it drops when it ends.
    private var forgottenDuringDiscovery: Set<String> = []

    /// The named accounts the last status that read the configuration listed.
    private var listedAccounts: Set<String> = []

    /// Removals already handled. A later explicit sign-in can reuse a default login before adding its first model.
    private var handledRemovals: Set<String> = []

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

    /// Tracks whether Codex stopped being set up to use a bridge that answers.
    private var disconnection: BridgeOutage {
        didSet {
            if disconnection.reported != oldValue.reported { defaults.set(disconnection.reported, forKey: Self.disconnectionKey) }
        }
    }

    /// Signed-out accounts the user was told about, until they answer again.
    private var reportedSignedOut: Set<String> {
        didSet {
            if reportedSignedOut != oldValue { defaults.set(reportedSignedOut.sorted(), forKey: Self.signedOutKey) }
        }
    }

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
        disconnection = BridgeOutage(reported: defaults.bool(forKey: Self.disconnectionKey))
        reportedSignedOut = Set(defaults.object(forKey: Self.signedOutKey) as? [String] ?? [])
        newModels = history.unseen
        bridge.healthObserver = { [weak self] in self?.observe($0) }
        bridge.serviceChangeObserver = { [weak self] in self?.pauseOutages() }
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
        pauseOutages()
    }

    /// Makes both outages start counting again.
    private func pauseOutages() {
        outage.pause()
        disconnection.pause()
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
        await announceSignedOut()
    }

    /// Whether the provider catalogs are old enough to read again.
    private func isDiscoveryDue(at date: Date) -> Bool {
        guard let lastDiscovery else { return true }
        return date.timeIntervalSince(lastDiscovery) >= Self.discoveryInterval
    }

    /// Reads the provider catalogs now, for a user who is looking at them.
    ///
    /// - Parameter account: The only account to ask, such as the one a list is filtered by, or nil for every account
    ///   that is turned on. An API account is asked only when it is named, because its catalog can be long.
    /// - Returns: Whether any provider answered.
    func discoverNow(account: String? = nil) async -> Bool {
        await discoverModels(
            at: Date(),
            account: account
        ) == true
    }

    /// Asks one account whether it is signed in and what it offers.
    ///
    /// - Returns: What this check found, or nil when it could not run, for example during another discovery.
    func checkAccount(_ account: String) async -> AccountState? {
        await discoverModels(
            at: Date(),
            account: account
        ) == nil ? nil : accountStates[account]
    }

    /// Whether the last check listed an account's models without proving its key.
    func isKeyUnproved(of account: String) -> Bool {
        catalogs.first { $0.account == account }?.keyUnproved ?? false
    }

    /// Drops what is known about an account the user removed.
    func forget(_ account: String) {
        if isDiscovering { forgottenDuringDiscovery.insert(account) }
        catalogs.removeAll { $0.account == account }
        accountStates[account] = nil
        unannounced.removeAll { $0.id.account == account }
        reportedSignedOut.remove(account)
        history.forget(account)
    }

    /// Forgets the named accounts a status no longer lists, such as one removed with the CLI while the app was closed.
    ///
    /// A provider's default login is forgotten once the status names it as removed. A status that could not read
    /// the configuration, or one from a service that does not list accounts, changes nothing: its empty list says
    /// nothing about the accounts.
    /// An account the previous status listed is forgotten too, even before anything is known about it, so that a
    /// discovery still running cannot bring it back.
    /// - Parameter snapshot: The latest status.
    /// - Returns: The accounts forgotten.
    @discardableResult
    func forgetAccounts(missingFrom snapshot: BridgeSnapshot) -> Set<String> {
        guard snapshot.modelsError == nil, let connections = snapshot.connections else { return [] }
        let listed = Set(connections.map(\.id))
        let unlisted = listedAccounts.subtracting(listed).filter { BridgeProvider.names[$0] == nil }
        listedAccounts = listed
        for account in unlisted { forget(account) }
        let removedLogins = snapshot.removedLogins.map { Set($0) } ?? handledRemovals.subtracting(listed)
        let newlyRemoved = removedLogins.subtracting(handledRemovals)
        handledRemovals = removedLogins
        for login in newlyRemoved { forget(login) }
        return unlisted.union(forgetAccounts(notIn: listed)).union(newlyRemoved)
    }

    /// Forgets the named accounts the bridge no longer lists.
    ///
    /// A provider's default login is kept: the bridge lists it only once it is changed.
    /// - Parameter accounts: The accounts the latest status lists.
    /// - Returns: The accounts forgotten.
    @discardableResult
    func forgetAccounts(notIn accounts: Set<String>) -> Set<String> {
        let remembered = Set(history.known.keys)
            .union(history.unseen.map(\.id.account))
            .union(catalogs.map(\.account))
        let forgotten = remembered.subtracting(accounts).filter { BridgeProvider.names[$0] == nil }
        for account in forgotten { forget(account) }
        return forgotten
    }

    /// Hides models the user does not want to add.
    func dismissNewModels() {
        history.dismissUnseen()
    }

    /// Reports an outage or a disconnection once and withdraws the report when it ends.
    private func checkHealth() async {
        let episodes = (outage.episode, disconnection.episode)
        let health = await bridge.checkHealth()
        if Task.isCancelled { return }
        // A user action that settled the outage meanwhile makes this result out of date.
        await record(
            episodes.0 == outage.episode ? health : .inconclusive,
            in: \.outage,
            as: health == .notRunning ? .stopped : .unresponsive
        )
        if Task.isCancelled { return }
        await record(
            episodes.1 == disconnection.episode ? connectionHealth(health) : .inconclusive,
            in: \.disconnection,
            as: .disconnected
        )
        history.removeUnseen(bridge.addedModels)
    }

    /// Describes Codex's connection like the health of the bridge. Only a bridge that answers can lose Codex.
    private func connectionHealth(_ health: BridgeHealth) -> BridgeHealth {
        if health == .notExpected { return .notExpected }
        guard health == .responding, let isConnected = bridge.isCodexConnected else { return .inconclusive }
        return isConnected ? .responding : .unresponsive
    }

    /// Records one check and tells the user what changed.
    ///
    /// - Parameter incident: The outage the check belongs to.
    /// - Parameter event: How the outage is announced.
    private func record(
        _ health: BridgeHealth,
        in incident: ReferenceWritableKeyPath<BridgeMonitor, BridgeOutage>,
        as event: NotificationEvent
    ) async {
        switch self[keyPath: incident].record(health) {
        case .began:
            await report(
                incident,
                as: event
            )
        case .ended: notifier.withdraw(event)
        case nil: break
        }
    }

    /// Notifies the user unless the outage ends or the user changes the service first.
    ///
    /// Withdraws a notification already handed to macOS only once the outage is known to have ended.
    /// Only one is submitted at a time, even across sleep, so a late answer cannot concern a later outage.
    private func report(
        _ incident: ReferenceWritableKeyPath<BridgeMonitor, BridgeOutage>,
        as event: NotificationEvent
    ) async {
        let episode = self[keyPath: incident].episode
        var submitted = false
        let accepted = await notifier.notify(event) {
            let current = self[keyPath: incident]
            if Task.isCancelled || current.isSubmitting || !current.isConfirmed || current.episode != episode { return nil }
            submitted = true
            self[keyPath: incident].isSubmitting = true
            switch event {
            case .stopped: return .stopped
            case .disconnected: return .disconnected
            default: return .unresponsive
            }
        }
        if submitted { self[keyPath: incident].isSubmitting = false }
        guard accepted else { return }
        if !self[keyPath: incident].markReported(episode) { notifier.withdraw(event) }
    }

    /// Ends an outage that a user action resolved between checks.
    ///
    /// Failures seen this way are ignored, because only consecutive periodic checks may begin an outage.
    private func observe(_ health: BridgeHealth) {
        if health == .responding || health == .notExpected, outage.record(health) == .ended { notifier.withdraw(.unresponsive) }
        let connection = connectionHealth(health)
        if connection == .responding || connection == .notExpected, disconnection.record(connection) == .ended {
            notifier.withdraw(.disconnected)
        }
    }

    /// Compares provider catalogs with the baseline and queues additions to be announced together.
    ///
    /// Runs one discovery at a time, because each one launches every provider CLI.
    /// - Parameter account: The only account to ask, or nil for all of them.
    /// - Returns: Whether any account answered, or nil when the discovery did not run or was cancelled.
    @discardableResult
    private func discoverModels(
        at date: Date,
        account: String? = nil
    ) async -> Bool? {
        if isDiscovering { return nil }
        isDiscovering = true
        forgottenDuringDiscovery = []
        defer { isDiscovering = false }
        let read = await bridge.readCatalogs(of: account)
        guard let read, !Task.isCancelled else { return nil }
        // An account removed while its CLI answered must not come back with that answer.
        let forgotten = forgottenDuringDiscovery
        let report = ModelCatalog.Report(
            catalogs: read.catalogs.filter { !forgotten.contains($0.account) },
            problems: read.problems?.filter { !forgotten.contains($0.account) }
        )
        if let account, forgotten.contains(account) { return nil }
        let catalogs = report.catalogs
        if account == nil { lastDiscovery = date }
        for catalog in catalogs { accountStates[catalog.account] = .signedIn }
        for problem in report.problems ?? [] { accountStates[problem.account] = problem.reason }
        // A check of one account that neither lists it nor reports a problem, such as after the CLI removed it,
        // proves nothing, so the account is no longer shown as working.
        if let account,
           !catalogs.contains(where: { $0.account == account }),
           !(report.problems ?? []).contains(where: { $0.account == account }) {
            accountStates[account] = .failed
        }
        let answered = Set(catalogs.map(\.account))
        if !reportedSignedOut.isDisjoint(with: answered) {
            reportedSignedOut.subtract(answered)
            if reportedSignedOut.isEmpty { notifier.withdraw(.signIn) }
        }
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
        let accepted = await notifier.notify(.newModels) {
            if Task.isCancelled || !bridge.isModelListCurrent { return nil }
            submitted = unannounced.filter { history.unseen.contains($0) }.waiting(
                added: bridge.addedModels,
                disabledAccounts: bridge.disabledAccounts
            )
            unannounced = []
            return submitted.isEmpty ? nil : .newModels(submitted)
        }
        if !accepted { unannounced = submitted + unannounced }
    }

    /// Announces accounts that signed out while Codex offers their models, once until they answer again.
    private func announceSignedOut() async {
        if unreportedSignedOut.isEmpty { return }
        var submitted: Set<String> = []
        let accepted = await notifier.notify(.signIn) {
            if Task.isCancelled || !bridge.isModelListCurrent { return nil }
            submitted = unreportedSignedOut
            // Taken off the list at once, so a check that starts before macOS answers does not repeat it.
            reportedSignedOut.formUnion(submitted)
            return submitted.isEmpty ? nil : .signIn(accounts: submitted.map(bridge.accountName).sorted())
        }
        if !accepted { reportedSignedOut.subtract(submitted) }
    }

    /// Signed-out accounts with models in the picker that the user has not been told about.
    private var unreportedSignedOut: Set<String> {
        Set(bridge.addedModels.map(\.account)).filter { accountStates[$0] == .signedOut && !reportedSignedOut.contains($0) }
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
