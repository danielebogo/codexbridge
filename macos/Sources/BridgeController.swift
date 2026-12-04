import AppKit
import Darwin
import Foundation

struct BridgeModel: Decodable, Identifiable {
    let id: String
    let name: String
    let provider: String
    let visible: Bool

    var providerName: String { provider == "grok" ? "Grok" : "Claude Code" }
}

struct BridgeSnapshot: Decodable {
    let state: String
    let port: Int?
    let pid: Int?
    let revision: String?
    let uptimeSeconds: Int?
    let models: [BridgeModel]
}

@MainActor
final class BridgeController: ObservableObject {
    enum Installation {
        case missing
        case previous
        case bundled
    }

    @Published private(set) var snapshot: BridgeSnapshot?
    @Published private(set) var installation: Installation = .missing
    @Published private(set) var operation: String?
    /// A short, actionable failure message for the menu.
    @Published private(set) var issue: String?

    private let app = Bundle.main.bundleURL.resolvingSymlinksInPath()
    private let userHome = FileManager.default.homeDirectoryForCurrentUser
    private var bridgeDirectory: URL { app.appendingPathComponent("Contents/Resources/bridge") }
    private var runtime: URL { app.appendingPathComponent("Contents/Helpers/node") }

    /// The same local log that launchd uses for the bridge service.
    private var log: URL { userHome.appendingPathComponent("Library/Logs/codex-claude-bridge.log") }

    var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.10"
    }

    var inApplications: Bool {
        let folder = app.deletingLastPathComponent().path
        return folder == "/Applications" || folder == userHome.appendingPathComponent("Applications").path
    }

    func refresh() async {
        guard operation == nil else { return }
        operation = "Checking bridge"
        issue = nil
        defer { operation = nil }
        await readSnapshot()
    }

    func installOrMigrate() async {
        guard inApplications, installation != .bundled else { return }
        let migrating = installation == .previous
        await perform(
            title: migrating ? "Migrating bridge" : "Installing bridge",
            executable: URL(fileURLWithPath: "/bin/bash"),
            arguments: [script(migrating ? "migrate-app.sh" : "install.sh")]
        )
    }

    func restart() async {
        await runBridgeCommand("restart", title: "Restarting bridge")
    }

    func addModels() async {
        await runBridgeCommand("add", title: "Discovering models")
    }

    func remove(_ model: BridgeModel) async {
        guard model.visible else { return }
        await runBridgeCommand("remove", title: "Removing \(model.name)", arguments: [model.id])
    }

    func openLog() {
        if !FileManager.default.fileExists(atPath: log.path) {
            issue = "A bridge log has not been created yet."
        } else if !NSWorkspace.shared.open(log) {
            issue = "Could not open the bridge log."
        }
    }

    private func script(_ name: String) -> String {
        bridgeDirectory.appendingPathComponent("scripts/\(name)").path
    }

    private func runBridgeCommand(_ command: String, title: String, arguments: [String] = []) async {
        guard installation == .bundled else { return }
        await perform(
            title: title,
            executable: runtime,
            arguments: [script("codexbridge.js"), command] + arguments
        )
    }

    private func perform(title: String, executable: URL, arguments: [String]) async {
        guard operation == nil else { return }
        operation = title
        issue = nil
        defer { operation = nil }
        do {
            let result = try await execute(executable, arguments: arguments)
            let logged = appendLog(title, details: "Exit status \(result.exitCode)\n\(result.text)")
            if result.exitCode != 0 {
                issue = failureMessage("Action failed", logged: logged)
            }
        } catch {
            let logged = appendLog(title, details: error.localizedDescription)
            issue = failureMessage("Action failed", logged: logged)
        }
        await readSnapshot()
    }

    private func readSnapshot() async {
        let plist = userHome.appendingPathComponent("Library/LaunchAgents/com.codex-claude-bridge.plist")
        if let data = try? Data(contentsOf: plist),
           let job = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
           let args = job["ProgramArguments"] as? [String], args.count > 1 {
            let server = URL(fileURLWithPath: args[1]).resolvingSymlinksInPath()
            let bundled = bridgeDirectory.appendingPathComponent("src/server.js").resolvingSymlinksInPath()
            installation = server.path == bundled.path ? .bundled : .previous
        } else {
            installation = .missing
        }
        do {
            let result = try await execute(runtime, arguments: [script("app-state.js")])
            guard result.exitCode == 0 else {
                snapshot = nil
                let logged = appendLog("Checking bridge", details: result.text)
                issue = issue ?? failureMessage("Could not read bridge status", logged: logged)
                return
            }
            snapshot = try JSONDecoder().decode(BridgeSnapshot.self, from: Data(result.text.utf8))
        } catch {
            snapshot = nil
            let logged = appendLog("Checking bridge", details: error.localizedDescription)
            issue = issue ?? failureMessage("Could not read bridge status", logged: logged)
        }
    }

    /// Directs the user to diagnostics when the file is available.
    private func failureMessage(_ summary: String, logged: Bool) -> String {
        logged ? "\(summary). See Log." : "\(summary). The log could not be written."
    }

    /// Appends one command result without overwriting output from the running service.
    private func appendLog(_ title: String, details: String) -> Bool {
        do {
            try FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
            let descriptor = open(log.path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
            if descriptor < 0 {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
            let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
            let entry = "\n[\(Date().ISO8601Format())] App · \(title)\n\(details)\n"
            try file.write(contentsOf: Data(entry.utf8))
            return true
        } catch {
            NSLog("Could not append to the Codex Bridge log: %@", error.localizedDescription)
            return false
        }
    }

    private func execute(_ executable: URL, arguments: [String]) async throws -> AppCommand.Result {
        try await AppCommand.run(executable, arguments: arguments, from: bridgeDirectory)
    }
}
