import AppKit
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
    @Published private(set) var message: String?
    @Published private(set) var failed = false

    private let app = Bundle.main.bundleURL.resolvingSymlinksInPath()
    private let userHome = FileManager.default.homeDirectoryForCurrentUser
    private var bridgeDirectory: URL { app.appendingPathComponent("Contents/Resources/bridge") }
    private var runtime: URL { app.appendingPathComponent("Contents/Helpers/node") }

    var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.1"
    }

    var inApplications: Bool {
        let folder = app.deletingLastPathComponent().path
        return folder == "/Applications" || folder == userHome.appendingPathComponent("Applications").path
    }

    func refresh() async {
        guard operation == nil else { return }
        operation = "Checking bridge"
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
        let log = userHome.appendingPathComponent("Library/Logs/codex-claude-bridge.log")
        if FileManager.default.fileExists(atPath: log.path) {
            NSWorkspace.shared.open(log)
        } else {
            failed = true
            message = "A bridge log has not been created yet."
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
        message = nil
        defer { operation = nil }
        do {
            let result = try await execute(executable, arguments: arguments)
            failed = result.exitCode != 0
            message = result.text.isEmpty ? (failed ? "The operation failed." : "Done.") : result.text
        } catch {
            failed = true
            message = error.localizedDescription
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
                failed = true
                message = result.text
                return
            }
            snapshot = try JSONDecoder().decode(BridgeSnapshot.self, from: Data(result.text.utf8))
        } catch {
            snapshot = nil
            failed = true
            message = "Could not read the bridge state. \(error.localizedDescription)"
        }
    }

    private func execute(_ executable: URL, arguments: [String]) async throws -> CommandResult {
        let directory = bridgeDirectory
        let home = userHome
        return try await Task.detached(priority: .userInitiated) {
            let process = Process()
            process.executableURL = executable
            process.arguments = arguments
            process.currentDirectoryURL = directory
            var environment = ProcessInfo.processInfo.environment
            let directories = [".grok/bin", ".local/bin", ".volta/bin"].map { home.appendingPathComponent($0).path }
            environment["PATH"] = (directories + ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":")
            environment.removeValue(forKey: "NODE_OPTIONS")
            environment.removeValue(forKey: "NODE_PATH")
            environment.removeValue(forKey: "CODEX_CLAUDE_BRIDGE_HOME")
            process.environment = environment
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            try process.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return CommandResult(
                exitCode: process.terminationStatus,
                text: String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            )
        }.value
    }
}

private struct CommandResult: Sendable {
    let exitCode: Int32
    let text: String
}
