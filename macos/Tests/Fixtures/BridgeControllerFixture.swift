import Foundation

/// A temporary home with an installed bridge, and commands that never reach the real service.
@MainActor
final class BridgeControllerFixture {
    /// The state reported by the status script.
    var state = "stopped"

    /// Whether launchd may run the bridge, which is false after an intentional stop.
    var enabled = true

    /// Runs after a command's answer is decided and before the controller receives it.
    var beforeAnswer: (_ arguments: [String]) async -> Void = { _ in }

    /// Commands that change the bridge, in order.
    private(set) var commands: [String] = []

    /// The exit status of every command that changes the bridge.
    var commandExitCode: Int32 = 0

    /// Removed with the fixture.
    private let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    /// Writes a LaunchAgent for the requested installation, or none when it is missing.
    init(installation: BridgeController.Installation = .bundled) throws {
        let agents = home.appendingPathComponent("Library/LaunchAgents")
        try FileManager.default.createDirectory(at: agents, withIntermediateDirectories: true)
        if installation == .missing { return }
        let checkout = installation == .bundled ? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/bridge") : home
        let server = checkout.appendingPathComponent("src/server.js")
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
            let answer = await run(arguments)
            await beforeAnswer(arguments)
            return answer
        }
    }

    /// Answers provider discovery, the status script or a command.
    private func run(_ arguments: [String]) -> AppCommand.Result {
        if arguments.last == "catalogs" { return .init(exitCode: 0, text: #"{"catalogs":[]}"#) }
        guard arguments[0].hasSuffix("app-state.js") else {
            commands.append(arguments[1])
            return .init(exitCode: commandExitCode, text: "")
        }
        return .init(
            exitCode: 0,
            text: #"{"state":"\#(state)","enabled":\#(enabled),"verifiable":true,"models":[]}"#
        )
    }
}
