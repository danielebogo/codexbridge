import Foundation
import Sparkle

/// Authenticates against the private release repository and hands signed updates to Sparkle.
@MainActor
final class BridgeUpdates: NSObject, ObservableObject, SPUUpdaterDelegate {
    /// The canonical repository whose GitHub Releases supply Codex Bridge updates.
    private static let repository = "danielebogo/codexbridge"

    /// Persists the selected build across the app relaunch performed by Sparkle.
    private static let restartKey = "restartBridgeAfterUpdatingToBuild"

    /// Indicates that the app is fetching release metadata or running Sparkle.
    @Published private(set) var checking = false

    /// Describes the result of a manual check in the menu.
    @Published private(set) var status: String?

    /// Holds the authenticated feed's GitHub API URL for the active check.
    private var feed: URL?

    /// Retains the updater for the app session so its install driver can finish.
    private lazy var controller = SPUStandardUpdaterController(
        startingUpdater: false,
        updaterDelegate: self,
        userDriverDelegate: nil
    )

    /// Records whether Sparkle has passed its one-time initialization.
    private var started = false

    /// Checks the latest stable release and opens Sparkle only for newer signed updates.
    func check(installedVersion: String) async {
        guard !checking else { return }
        checking = true
        status = nil
        do {
            let json = try await github(["api", "--hostname", "github.com", "repos/\(Self.repository)/releases/latest"])
            let release = try JSONDecoder().decode(UpdateRelease.self, from: Data(json.utf8))
            let version = try release.version()
            if version.compare(installedVersion, options: .numeric) != .orderedDescending {
                finish("Codex Bridge is up to date.")
                return
            }
            guard let feedID = release.appcastID else {
                finish("Version \(version) is on GitHub. Its in-app package is unavailable.")
                return
            }
            let token = try await github(["auth", "token", "--hostname", "github.com"])
            guard token.range(of: #"^[A-Za-z0-9_]+$"#, options: .regularExpression) != nil else {
                throw UpdateFailure.githubAccess
            }
            feed = URL(string: "https://api.github.com/repos/\(Self.repository)/releases/assets/\(feedID)")
            controller.updater.httpHeaders = [
                "Authorization": "Bearer \(token)",
                "Accept": "application/octet-stream",
            ]
            if !started {
                try controller.updater.start()
                started = true
            }
            status = "Version \(version) is available. Finish active Codex turns before installing."
            controller.updater.checkForUpdates()
        } catch let error as UpdateFailure {
            finish(error.localizedDescription)
        } catch {
            finish("Could not check for updates.")
        }
    }

    /// Returns the authenticated GitHub release asset address for Sparkle's current check.
    func feedURLString(for updater: SPUUpdater) -> String? {
        feed?.absoluteString
    }

    /// Keeps authenticated requests within the expected GitHub API asset endpoint.
    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        guard let url = request.url,
              url.scheme == "https", url.host == "api.github.com", url.port == nil,
              url.path.hasPrefix("/repos/\(Self.repository)/releases/assets/")
        else {
            request.setValue(nil, forHTTPHeaderField: "Authorization")
            return
        }
    }

    /// Uses the notes embedded in the signed feed without fetching another authenticated URL.
    func updater(_ updater: SPUUpdater, shouldDownloadReleaseNotesForUpdate item: SUAppcastItem) -> Bool {
        false
    }

    /// Remembers which version was accepted so the new app can reload its bundled service.
    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        UserDefaults.standard.set(item.versionString, forKey: Self.restartKey)
    }

    /// Releases the short-lived authorization header at the end of the update session.
    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        updater.httpHeaders = nil
        finish(error == nil ? nil : "The update check did not finish. Try again from the menu.")
    }

    /// Consumes the restart marker only once the installed app matches the selected update.
    func takeBridgeRestartRequest() -> Bool {
        guard
            let pending = UserDefaults.standard.string(forKey: Self.restartKey),
            pending == Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        else {
            return false
        }
        UserDefaults.standard.removeObject(forKey: Self.restartKey)
        return true
    }

    /// Uses the existing GitHub CLI session without saving or logging its credentials.
    private func github(_ arguments: [String]) async throws -> String {
        let result = try await AppCommand.run(
            URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["gh"] + arguments,
            from: Bundle.main.bundleURL,
            environment: ["GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1"]
        )
        if result.exitCode == 127 { throw UpdateFailure.missingGitHubCLI }
        if result.exitCode != 0 { throw UpdateFailure.githubAccess }
        return result.text
    }

    /// Ends the active check and removes any retained GitHub authorization.
    private func finish(_ message: String?) {
        if feed != nil { controller.updater.httpHeaders = nil }
        feed = nil
        status = message
        checking = false
    }
}
