import Foundation
import Sparkle

/// Finds newer public releases and hands signed updates to Sparkle.
@MainActor
final class BridgeUpdates: NSObject, ObservableObject, SPUUpdaterDelegate {
    /// Whether the user asked for a check or the app is checking on its own.
    enum Trigger {
        /// The app just opened. Only a newer release is worth showing.
        case launch

        /// The app has been open since the last scheduled check.
        case scheduled

        /// The menu bar panel opened, possibly after the app had been running for a while.
        case panelOpened

        /// The user chose Check for Updates.
        case manual
    }

    /// Persists the selected build across the app relaunch performed by Sparkle.
    private static let restartKey = "restartBridgeAfterUpdatingToBuild"

    /// Where Sparkle keeps the build the user chose to skip.
    private static let sparkleSkipKey = "SUSkippedVersion"

    /// Where the app keeps the release that skip refers to, so a later release is still shown.
    private static let skippedReleaseKey = "skippedRelease"

    /// Matches GitHub's cache lifetime so frequent openings do not repeat the same request.
    private static let automaticCheckInterval: Duration = .seconds(60)

    /// How often an open app looks for a release, which is not urgent.
    private static let scheduledCheckInterval: Duration = .seconds(6 * 60 * 60)

    /// Where the version the user already knows about is stored, so each one is announced once.
    private static let announcedKey = "announcedUpdate"

    /// Where the choice to check without being asked is stored.
    private static let automaticKey = "checksForUpdatesAutomatically"

    /// Where the time of the last successful check is stored.
    private static let lastCheckedKey = "lastUpdateCheck"

    /// Whether the app may look for a new version on its own. A manual check always works.
    @Published var checksAutomatically: Bool {
        didSet { defaults.set(checksAutomatically, forKey: Self.automaticKey) }
    }

    /// When the latest release was last read, across launches.
    @Published private(set) var lastChecked: Date? {
        didSet { defaults.set(lastChecked, forKey: Self.lastCheckedKey) }
    }

    /// Indicates that the app is checking for a release or running Sparkle.
    @Published private(set) var busy = false

    /// Describes the result of a manual check or installation in the menu.
    @Published private(set) var status: String?

    /// A newer release for the panel to present.
    @Published private(set) var offer: UpdateOffer?

    /// The most recent request, including explicit checks and failed attempts.
    private var lastCheck: ContinuousClock.Instant?

    /// The signed feed of the release being checked or offered.
    private var feed: URL?

    /// The update Sparkle found while probing the feed.
    private var probedUpdate: VerifiedUpdate?

    /// Resumes the check once Sparkle has finished probing the feed.
    private var probe: CheckedContinuation<Void, Never>?

    /// Retains the updater for the app session so its install driver can finish.
    private lazy var controller = SPUStandardUpdaterController(
        startingUpdater: false,
        updaterDelegate: self,
        userDriverDelegate: nil
    )

    /// Records whether Sparkle has passed its one-time initialization.
    private var started = false

    /// Reads the latest public release.
    private let findRelease: () async throws -> UpdateRelease

    /// Verifies a release's feed in place of Sparkle, or nil outside tests.
    private let verify: ((UpdateRelease) async -> VerifiedUpdate?)?

    /// Stores the user's choices and what must survive a relaunch.
    private let defaults: UserDefaults

    /// Announces a release found while nobody is looking.
    private let notifier: BridgeNotifying?

    /// Repeats the check until the app exits.
    private var schedule: Task<Void, Never>?

    /// Checks GitHub and Sparkle unless tests supply their own release and verification.
    init(
        findRelease: @escaping () async throws -> UpdateRelease = { try await BridgeUpdates.latestRelease() },
        verify: ((UpdateRelease) async -> VerifiedUpdate?)? = nil,
        notifier: BridgeNotifying? = nil,
        defaults: UserDefaults = .standard
    ) {
        self.findRelease = findRelease
        self.verify = verify
        self.notifier = notifier
        self.defaults = defaults
        checksAutomatically = defaults.object(forKey: Self.automaticKey) as? Bool ?? true
        lastChecked = defaults.object(forKey: Self.lastCheckedKey) as? Date
    }

    /// Checks now and then regularly while the app stays open.
    func start() {
        schedule = Task { [weak self] in
            await self?.check(.launch)
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.scheduledCheckInterval)
                await self?.check(.scheduled)
            }
        }
    }

    /// Looks for a newer stable release without showing a dialog or installing anything.
    /// - Parameter now: Monotonic time at which the check was requested.
    func check(_ trigger: Trigger, at now: ContinuousClock.Instant = ContinuousClock().now) async {
        guard !busy, trigger == .manual || checksAutomatically else { return }
        if trigger != .manual, let lastCheck, lastCheck.duration(to: now) < Self.automaticCheckInterval {
            return
        }
        lastCheck = now
        busy = true
        status = nil
        do {
            // Asking again overrides an earlier skip, which would otherwise hide the update from Sparkle.
            if trigger == .manual {
                defaults.removeObject(forKey: Self.sparkleSkipKey)
                defaults.removeObject(forKey: Self.skippedReleaseKey)
            }
            let release = try await findRelease()
            // Rejects an unusable tag before anything is compared with it or shown.
            _ = try release.version()
            lastChecked = Date()
            if let installed = versionOnDisk, installed != runningVersion {
                offer = nil
                status = "Version \(installed) is already installed. Quit and reopen Codex Bridge to use it."
            } else if try !release.isNewer(than: runningVersion) {
                offer = nil
                if trigger == .manual { status = "Codex Bridge is up to date." }
            } else {
                offer = try UpdateOffer(
                    release: release,
                    update: await verifiedUpdate(in: release),
                    skippedVersion: defaults.string(forKey: Self.skippedReleaseKey)
                )
            }
        } catch {
            if trigger == .manual { status = (error as? UpdateFailure ?? .releaseUnavailable).localizedDescription }
        }
        busy = false
        await announceOffer(after: trigger)
    }

    /// Announces each version once, unless the user already saw it in the app.
    private func announceOffer(after trigger: Trigger) async {
        guard let version = offer?.version, version != defaults.string(forKey: Self.announcedKey) else { return }
        if trigger == .launch || trigger == .scheduled {
            // A check that ends while macOS answers can offer another version, or show this one in the app.
            let accepted = await notifier?.notify(.update) {
                offer?.version == version && version != defaults.string(forKey: Self.announcedKey) ? .update(version: version) : nil
            }
            guard accepted == true, offer?.version == version else { return }
        }
        defaults.set(version, forKey: Self.announcedKey)
    }

    /// Whether the offered update can be installed now. Relaunching the app would interrupt a change of the bridge.
    func canInstall(over bridge: BridgeController) -> Bool {
        guard case .installable = offer else { return false }
        return !busy && bridge.operation == nil
    }

    /// Opens Sparkle to verify, confirm and install the offered update.
    func install(over bridge: BridgeController) {
        guard canInstall(over: bridge), controller.updater.canCheckForUpdates else { return }
        busy = true
        status = nil
        controller.updater.checkForUpdates()
    }

    /// Returns the signed feed published with the offered release.
    func feedURLString(for updater: SPUUpdater) -> String? {
        feed?.absoluteString
    }

    /// Records that Sparkle considers the feed's update valid for this Mac.
    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        probedUpdate = VerifiedUpdate(
            version: item.displayVersionString,
            archive: item.isInformationOnlyUpdate ? nil : item.fileURL
        )
    }

    /// GitHub's asset API returns the archive, rather than its metadata, only for this media type.
    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        guard request.url?.host == "api.github.com" else { return }
        request.setValue("application/octet-stream", forHTTPHeaderField: "Accept")
    }

    /// Uses the notes embedded in the signed feed without fetching another URL.
    func updater(_ updater: SPUUpdater, shouldDownloadReleaseNotesForUpdate item: SUAppcastItem) -> Bool {
        false
    }

    /// Removes the offer when the user skips it in Sparkle.
    func updater(_ updater: SPUUpdater, userDidMake choice: SPUUserUpdateChoice, forUpdate item: SUAppcastItem, state: SPUUserUpdateState) {
        guard choice == .skip else { return }
        defaults.set(item.displayVersionString, forKey: Self.skippedReleaseKey)
        offer = nil
    }

    /// Remembers which version was accepted so the new app can reload its bundled service.
    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        defaults.set(item.versionString, forKey: Self.restartKey)
    }

    /// Ends a probe or an installation. Dismissing Sparkle keeps the offer in the panel.
    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        if updateCheck == .updateInformation {
            probe?.resume()
            probe = nil
            return
        }
        busy = false
        if let error = error as NSError?, error.domain == SUSparkleErrorDomain, error.code == SUError.installationCanceledError.rawValue { return }
        if error != nil { status = "The update did not finish. Try again from the menu." }
    }

    /// Consumes the restart marker only once the installed app matches the selected update.
    func takeBridgeRestartRequest() -> Bool {
        guard
            let pending = defaults.string(forKey: Self.restartKey),
            pending == Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        else {
            return false
        }
        defaults.removeObject(forKey: Self.restartKey)
        return true
    }

    /// The version of the running process.
    var runningVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// The version in the app bundle now, which Homebrew or a manual install may have replaced.
    private var versionOnDisk: String? {
        let info = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")
        return NSDictionary(contentsOf: info)?["CFBundleShortVersionString"] as? String
    }

    /// Reads the latest public release without GitHub credentials.
    private static func latestRelease() async throws -> UpdateRelease {
        var request = URLRequest(url: UpdateRelease.latest, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateFailure.releaseUnavailable }
        return try JSONDecoder().decode(UpdateRelease.self, from: data)
    }

    /// Lets Sparkle check the feed's signature and system requirements without showing any interface.
    private func verifiedUpdate(in release: UpdateRelease) async -> VerifiedUpdate? {
        if let verify { return await verify(release) }
        // Sparkle cannot replace an app running from a disk image or a translocated copy.
        let volume = try? Bundle.main.bundleURL.resourceValues(forKeys: [.volumeIsReadOnlyKey])
        guard let releaseFeed = release.feed, volume?.volumeIsReadOnly != true else { return nil }
        feed = releaseFeed
        do {
            if !started {
                try controller.updater.start()
                started = true
            }
        } catch {
            NSLog("Could not start the Codex Bridge updater: %@", error.localizedDescription)
            return nil
        }
        guard !controller.updater.sessionInProgress else { return nil }
        probedUpdate = nil
        await withCheckedContinuation { continuation in
            probe = continuation
            controller.updater.checkForUpdateInformation()
        }
        return probedUpdate
    }
}
