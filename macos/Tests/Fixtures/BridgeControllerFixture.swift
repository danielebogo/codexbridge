import Foundation

/// A temporary home with an installed bridge, and commands that never reach the real service.
@MainActor
final class BridgeControllerFixture {
    /// The state reported by the status script.
    var state = "stopped"

    /// Launchd's enabled state, or nil when the status cannot read it.
    var enabled: Bool? = true

    /// Whether the status script finds Codex set up to use the bridge.
    var isConnected = true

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

    /// Names given to the accounts that commands added, by identifier.
    private var accountNames: [String: String] = [:]

    /// Accounts that are turned off. Commands that turn one on or off update it.
    var disabledAccounts: Set<String> = []

    /// Accounts paused by the budget, which are also turned off. Commands that pause or turn one on update it.
    var pausedAccounts: Set<String> = []

    /// Accounts whose CLI says that nobody is signed in.
    var signedOutAccounts: Set<String> = []

    /// Accounts whose check fails without a report, as after a timeout.
    var failingChecks: Set<String> = []

    /// Why the status could not read the configuration, or nil when it could.
    var modelsError: String?

    /// Accounts whose check gives a report that does not mention them, as after the CLI removed them.
    var unlistedChecks: Set<String> = []

    /// What each command received on standard input, in order. Commands without input are left out.
    private(set) var inputs: [String] = []

    /// Every command that changes an account, with its arguments.
    private(set) var accountCommands: [[String]] = []

    /// What `app-state.js providers` answers.
    var providersAnswer = AppCommand.Result(exitCode: 0, text: ProviderListing.reportFixture)

    /// Accounts whose catalog answers anyone, so that it does not prove their key.
    var unprovedKeys: Set<String> = []

    /// What `app-state.js usage` answers.
    var usageAnswer = AppCommand.Result(exitCode: 0, text: #"{"version":1,"days":{}}"#)

    /// What `app-state.js diagnostics` answers.
    var diagnosticsAnswer = AppCommand.Result(exitCode: 0, text: #"{"running":false}"#)

    /// What `app-state.js credits` answers.
    var creditsAnswer = AppCommand.Result(exitCode: 0, text: #"{"credits":[]}"#)

    /// What `app-state.js export` answers.
    var exportAnswer = AppCommand.Result(exitCode: 0, text: #"{"log":[]}"#)

    /// The status script's `problems`, as JSON.
    var problems = "[]"

    /// What a failed command prints.
    var failureText = ""

    /// The exit status of every command that changes the bridge.
    var commandExitCode: Int32 = 0

    /// The saved LaunchAgent.
    private let agent: URL

    /// The server it runs.
    private var server = ""

    /// Removed with the fixture.
    private let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    /// Writes a LaunchAgent for the requested installation, or none when it is missing.
    init(installation: BridgeController.Installation = .bundled) throws {
        agent = home.appendingPathComponent("Library/LaunchAgents/com.codex-claude-bridge.plist")
        try FileManager.default.createDirectory(at: agent.deletingLastPathComponent(), withIntermediateDirectories: true)
        if installation == .missing { return }
        let checkout = installation == .bundled ? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/bridge") : home
        server = checkout.appendingPathComponent("src/server.js").path
        try saveAgent(keepAlive: true)
    }

    /// Writes the LaunchAgent as the installer and the keep-running command do.
    private func saveAgent(keepAlive: Bool) throws {
        let job = try PropertyListSerialization.data(
            fromPropertyList: ["ProgramArguments": ["node", server], "KeepAlive": keepAlive],
            format: .xml,
            options: 0
        )
        try job.write(to: agent)
    }

    deinit {
        try? FileManager.default.removeItem(at: home)
    }

    /// Builds a controller confined to this fixture.
    func makeController() -> BridgeController {
        BridgeController(userHome: home) { [self] _, arguments, _, _, input in
            if let input { inputs.append(String(decoding: input, as: UTF8.self)) }
            let answer = await run(arguments)
            await beforeAnswer(arguments)
            return answer
        }
    }

    /// Answers provider discovery, the status script or a command.
    private func run(_ arguments: [String]) -> AppCommand.Result {
        if arguments.last == "providers" { return providersAnswer }
        if arguments.last == "tools" {
            return .init(exitCode: 0, text: #"{"tools":[{"provider":"claude","command":"claude","path":"/test/claude","version":"2.1.4","multipleAccounts":true},{"provider":"grok","command":"grok","multipleAccounts":true},{"provider":"antigravity","command":"agy","path":"/test/agy","multipleAccounts":false},{"provider":"copilot","command":"copilot","path":"/test/copilot","version":"1.0.129","multipleAccounts":true}]}"#)
        }
        if arguments.count == 3, arguments[1] == "catalogs" { return answer(of: arguments[2]) }
        if arguments.last == "usage" { return usageAnswer }
        if arguments.last == "diagnostics" { return diagnosticsAnswer }
        if arguments.last == "credits" { return creditsAnswer }
        if arguments.last == "export" { return exportAnswer }
        if arguments.last == "catalogs" {
            let models = catalog.map { #"{"model":"\#($0)","name":"\#($0)"}"# }.joined(separator: ",")
            return .init(exitCode: 0, text: #"{"catalogs":[{"provider":"\#(provider)","models":[\#(models)]}]}"#)
        }
        guard arguments[0].hasSuffix("app-state.js") else {
            commands.append(arguments[1])
            if arguments[1] == "account" {
                let output = changeAccount(Array(arguments[2...]))
                return .init(exitCode: commandExitCode, text: commandExitCode == 0 ? output : failureText)
            } else if arguments[1] == "keep-running" {
                if commandExitCode == 0 { try? saveAgent(keepAlive: arguments[2] == "on") }
            } else {
                changeModel(arguments)
            }
            return .init(exitCode: commandExitCode, text: commandExitCode == 0 ? "" : failureText)
        }
        let models = pickerModels
            .map { #"{"id":"\#($0)","name":"\#(aliases[$0] ?? $0)","originalName":"\#($0)","provider":"\#(provider)","model":"\#($0)","visible":\#(!hiddenModels.contains($0)),"reasoning":true,"images":true,"contextWindow":256000}"# }
            .joined(separator: ",")
        let accounts = connections
            .map { #"{"id":"\#($0)","provider":"\#(owner(of: $0))","name":"\#(BridgeProvider.names[$0] ?? accountNames[$0] ?? $0)","method":"\#(method(of: $0))",\#(method(of: $0) == "cli" ? "" : "\"hasKey\":true,")"billing":"\#(billing(of: $0))","enabled":\#(!disabledAccounts.contains($0)),"paused":\#(pausedAccounts.contains($0))}"# }
            .joined(separator: ",")
        let enabledState = enabled.map { $0 ? "true" : "false" } ?? "null"
        return .init(
            exitCode: statusExitCode,
            text: #"{"state":"\#(state)","enabled":\#(enabledState),"verifiable":true,"connected":\#(isConnected),"port":\#(port),"pid":4821,"revision":"0123456789abcdef","uptimeSeconds":11520,"problems":\#(problems),"connections":[\#(accounts)],"models":[\#(models)]\#(modelsError.map { #","modelsError":"\#($0)""# } ?? "")}"#
        )
    }

    /// How the bridge reaches an account, by its provider.
    private func method(of account: String) -> String {
        switch owner(of: account) {
        case "claude", "grok", "antigravity", "copilot": return "cli"
        default: return "api"
        }
    }

    /// Who pays for an account, as the bridge reports it for its provider.
    private func billing(of account: String) -> String {
        switch owner(of: account) {
        case "openrouter": return "credits"
        case "nim": return "free"
        case "claude", "grok", "antigravity", "copilot": return "subscription"
        default: return "metered"
        }
    }

    /// The provider of an account named like `claude-work`.
    private func owner(of account: String) -> String {
        account.split(separator: "-").first.map(String.init) ?? account
    }

    /// Answers a check of one account with the catalog or a missing sign-in.
    private func answer(of account: String) -> AppCommand.Result {
        if failingChecks.contains(account) { return .init(exitCode: 1, text: "The check timed out.") }
        if unlistedChecks.contains(account) { return .init(exitCode: 0, text: #"{"catalogs":[],"problems":[]}"#) }
        let source = #""provider":"\#(owner(of: account))"\#(owner(of: account) == account ? "" : #","connection":"\#(account)""#)"#
        if signedOutAccounts.contains(account) {
            return .init(exitCode: 0, text: #"{"catalogs":[],"problems":[{\#(source),"reason":"signedOut"}]}"#)
        }
        let models = catalog.map { #"{"model":"\#($0)","name":"\#($0)"}"# }.joined(separator: ",")
        return .init(exitCode: 0, text: #"{"catalogs":[{\#(source),"keyUnproved":\#(unprovedKeys.contains(account)),"models":[\#(models)]}],"problems":[]}"#)
    }

    /// Records a command that changes an account, and applies it when it succeeds.
    ///
    /// - Returns: What the command prints when it succeeds, such as the identifier of an account it added.
    private func changeAccount(_ arguments: [String]) -> String {
        accountCommands.append(arguments)
        if commandExitCode != 0 { return "" }
        switch arguments[0] {
        case "add":
            let id = "\(arguments[1])-\(arguments[2].lowercased())"
            connections.append(id)
            accountNames[id] = arguments[2]
            return "Added \(arguments[2]).\nAccount ID: \(id)\n"
        case "pause-paid":
            for account in connections where ["metered", "credits"].contains(billing(of: account)) {
                disabledAccounts.insert(account)
                pausedAccounts.insert(account)
            }
        case "remove": connections.removeAll { $0 == arguments[1] }
        case "enable":
            disabledAccounts.remove(arguments[1])
            pausedAccounts.remove(arguments[1])
        case "pause":
            disabledAccounts.insert(arguments[1])
            pausedAccounts.insert(arguments[1])
        case "key", "models": break
        default: disabledAccounts.insert(arguments[1])
        }
        return ""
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
