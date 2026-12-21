import Foundation

/// A temporary home with an installed bridge, and commands that never reach the real service.
@MainActor
final class BridgeControllerFixture {
    /// The state reported by the status script.
    var state = "stopped"

    /// Launchd's enabled state, or nil when the status cannot read it.
    var enabled: Bool? = true

    /// The provider reported by both discovery and the status script.
    var provider = "claude"

    /// Configured models, in the picker unless they are also in `hiddenModels`.
    var pickerModels: [String] = []

    /// Configured models hidden from the picker. Commands that show or hide a model update it.
    var hiddenModels: Set<String> = []

    /// Models the provider offers.
    var catalog: [String] = []

    /// The exit status of the status script.
    var statusExitCode: Int32 = 0

    /// Runs after a command's answer is decided and before the controller receives it.
    var beforeAnswer: (_ arguments: [String]) async -> Void = { _ in }

    /// Commands that change the bridge, in order.
    private(set) var commands: [String] = []

    /// The model named by each command that shows or hides one, in order.
    private(set) var changedModels: [String] = []

    /// The account and the model named by each command that adds one, in order.
    private(set) var addedModels: [[String]] = []

    /// Names given to models, by identifier.
    private(set) var aliases: [String: String] = [:]

    /// The port reported by the status script.
    var port = 18787

    /// Accounts reported by the status script, by identifier. Models belong to the default login.
    var connections: [String] = []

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
        if arguments.last == "catalogs" {
            let models = catalog.map { #"{"model":"\#($0)","name":"\#($0)"}"# }.joined(separator: ",")
            return .init(exitCode: 0, text: #"{"catalogs":[{"provider":"\#(provider)","models":[\#(models)]}]}"#)
        }
        guard arguments[0].hasSuffix("app-state.js") else {
            commands.append(arguments[1])
            changeModel(arguments)
            return .init(exitCode: commandExitCode, text: "")
        }
        let models = pickerModels
            .map { #"{"id":"\#($0)","name":"\#(aliases[$0] ?? $0)","originalName":"\#($0)","provider":"\#(provider)","model":"\#($0)","visible":\#(!hiddenModels.contains($0)),"reasoning":true,"images":true,"contextWindow":256000}"# }
            .joined(separator: ",")
        let accounts = connections
            .map { #"{"id":"\#($0)","provider":"\#($0)","name":"\#(BridgeProvider.names[$0] ?? $0)","method":"cli","billing":"subscription"}"# }
            .joined(separator: ",")
        let enabledState = enabled.map { $0 ? "true" : "false" } ?? "null"
        return .init(
            exitCode: statusExitCode,
            text: #"{"state":"\#(state)","enabled":\#(enabledState),"verifiable":true,"port":\#(port),"pid":4821,"revision":"0123456789abcdef","uptimeSeconds":11520,"connections":[\#(accounts)],"models":[\#(models)]}"#
        )
    }

    /// Records a command that changes a model, and applies it when it succeeds.
    private func changeModel(_ arguments: [String]) {
        guard arguments.count > 2 else { return }
        if arguments[1] == "add" {
            addedModels.append(Array(arguments[2...]))
            return
        }
        changedModels.append(arguments[2])
        if commandExitCode != 0 { return }
        switch arguments[1] {
        case "show": hiddenModels.remove(arguments[2])
        case "rename": aliases[arguments[2]] = arguments[3].isEmpty ? nil : arguments[3]
        default: hiddenModels.insert(arguments[2])
        }
    }
}
