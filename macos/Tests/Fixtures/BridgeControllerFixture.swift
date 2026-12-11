import Foundation

/// A temporary home with an installed bridge, and commands that never reach the real service.
@MainActor
final class BridgeControllerFixture {
    /// The state reported by the status script.
    var state = "stopped"

    /// The exit status of every command that changes the bridge.
    var commandExitCode: Int32 = 0

    /// Removed with the fixture.
    private let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    /// Writes a LaunchAgent that points at the bridge bundled with the running process.
    init() throws {
        let agents = home.appendingPathComponent("Library/LaunchAgents")
        try FileManager.default.createDirectory(at: agents, withIntermediateDirectories: true)
        let server = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/bridge/src/server.js")
        let job = try PropertyListSerialization.data(
            fromPropertyList: ["ProgramArguments": ["node", server.path]],
            format: .xml,
            options: 0
        )
        try job.write(to: agents.appendingPathComponent("com.codex-claude-bridge.plist"))
    }

    deinit {
        try? FileManager.default.removeItem(at: home)
    }

    /// Builds a controller confined to this fixture.
    func makeController() -> BridgeController {
        BridgeController(userHome: home) { [self] _, arguments, _, _ in
            await run(arguments)
        }
    }

    /// Answers provider discovery, the status script or a command.
    private func run(_ arguments: [String]) -> AppCommand.Result {
        if arguments.last == "catalogs" { return .init(exitCode: 0, text: #"{"catalogs":[]}"#) }
        guard arguments[0].hasSuffix("app-state.js") else { return .init(exitCode: commandExitCode, text: "") }
        return .init(
            exitCode: 0,
            text: #"{"state":"\#(state)","enabled":true,"verifiable":true,"models":[]}"#
        )
    }
}
