import AppKit
import Darwin
import Foundation

struct BridgeModel: Decodable, Identifiable {
    let id: String
    let name: String
    let provider: String

    /// The named account it uses, or nil for the provider's default login.
    var connection: String?

    /// The provider's own identifier, which the slug can differ from.
    let model: String
    let visible: Bool

    /// The provider's own name for the model, or nil when an older service does not report it.
    var originalName: String?

    /// Whether the thinking effort can be adjusted.
    var reasoning: Bool?

    /// Whether prompts can include pictures.
    var images: Bool?

    /// Tokens the model can take into account, or nil until the provider reports them.
    var contextWindow: Int?

    /// What the model costs through this route, or nil when the provider does not list it.
    var pricing: ModelPricing?

    /// The context window in thousands or millions of tokens.
    var contextSummary: String? {
        contextWindow?.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_US")))
    }

    /// The provider's identity for the model, shared with discovered models.
    var identity: DiscoveredModel.ID {
        .init(
            provider: provider,
            connection: connection,
            model: model
        )
    }
}

struct BridgeSnapshot: Decodable {
    let state: String
    let port: Int?
    let pid: Int?
    let revision: String?
    let uptimeSeconds: Int?

    /// Chats with a turn running on a bridge model, or nil when the service does not report it.
    var activeTurns: Int?

    /// Whether Codex is set up to use this bridge, or nil when that could not be read.
    var connected: Bool?

    /// False after an intentional stop, or nil when launchd could not be read.
    let enabled: Bool?

    /// Whether the installation had the credentials and port needed to check the bridge.
    let verifiable: Bool?

    /// Why the model list is missing, when its configuration could not be read.
    let modelsError: String?
    let models: [BridgeModel]

    /// Accounts and endpoints in use, or nil when an older service does not report them.
    var connections: [BridgeConnection]?

    /// API accounts whose latest turn failed, until they answer again, or nil from an older service.
    var problems: [ProviderProblem]?

    /// Providers' default logins that were removed, which `connections` leaves out, or nil from an older service
    /// or when the configuration could not be read.
    var removedLogins: [String]?

    /// This status, with the accounts of the one before when it could not read the configuration.
    ///
    /// Such a status lists no accounts, which says nothing about them: keeping the last ones known stops their
    /// details from closing and their alerts from being withdrawn. Without an earlier status they are unknown.
    /// - Parameter known: The accounts of the last status that read the configuration, if any.
    func keepingAccounts(_ known: [BridgeConnection]?) -> BridgeSnapshot {
        guard modelsError != nil else { return self }
        var kept = self
        kept.connections = known
        return kept
    }

    /// The problems of accounts this status still lists, or nil when it reports none.
    ///
    /// The service learns about a removal only at its next request, so it can still report a removed account's
    /// problem for a while. Without a list of accounts, every problem counts.
    var currentProblems: [ProviderProblem]? {
        guard let connections else { return problems }
        return problems?.filter { problem in connections.contains { $0.id == problem.connection } }
    }

    /// Models shown in the Codex picker.
    var addedModels: Set<DiscoveredModel.ID> {
        Set(models.filter(\.visible).map(\.identity))
    }
}

@MainActor
final class BridgeController: ObservableObject, BridgeMonitoring {
    enum Installation {
        case missing
        case previous
        case bundled
    }

    @Published private(set) var snapshot: BridgeSnapshot?

    /// The accounts of the last status that read the configuration, or nil before one. A status that fails says
    /// nothing about them, so their details stay open.
    @Published private var knownConnections: [BridgeConnection]?

    @Published private(set) var installation: Installation = .missing

    /// Whether launchd starts the bridge at login and after an error, as saved in the LaunchAgent.
    @Published private(set) var keepsRunning = true

    @Published private(set) var operation: String?
    /// A short, actionable failure message for the menu.
    @Published private(set) var issue: String?

    /// Picker choices the user made that the status has not confirmed yet.
    @Published private var requestedVisibility: [BridgeModel.ID: Bool] = [:]

    /// Requested picker choices whose command has not started.
    private var pendingVisibility: [BridgeModel.ID: Bool] = [:]

    /// Accounts being turned on or off, until the status confirms it.
    @Published private var requestedAccountStates: [BridgeConnection.ID: Bool] = [:]

    /// Applies picker choices one at a time until none is left.
    private(set) var visibilityTask: Task<Void, Never>?

    /// Receives health proven by a successful action or read for the panel, which the monitor has not checked itself.
    ///
    /// The monitor sets it and owns the closure's lifetime. It is never called for the monitor's own checks.
    var healthObserver: ((BridgeHealth) -> Void)?

    /// The background discovery, which must not overlap a change the user asks for.
    private let discovery = CatalogDiscovery()

    /// Reports that a user action is about to change the service, before its outcome is known.
    ///
    /// The monitor sets it and owns the closure's lifetime. Model changes do not call it.
    var serviceChangeObserver: (() -> Void)?

    /// Counts the panel's own operations, so an unattended check that overlaps one can be discarded.
    private var operations = 0

    private let app = Bundle.main.bundleURL.resolvingSymlinksInPath()

    /// The home directory that holds the LaunchAgent and the log.
    private let userHome: URL

    /// Runs a command with its arguments, working directory, optional timeout and optional standard input.
    private let runCommand: (URL, [String], URL, TimeInterval?, Data?) async throws -> AppCommand.Result

    private var bridgeDirectory: URL { app.appendingPathComponent("Contents/Resources/bridge") }
    private var runtime: URL { app.appendingPathComponent("Contents/Helpers/node") }

    /// The folder where the bridge keeps its settings.
    var bridgeHome: URL { userHome.appendingPathComponent(".codex-claude-bridge") }

    /// The same local log that launchd uses for the bridge service.
    private var log: URL { userHome.appendingPathComponent("Library/Logs/codex-claude-bridge.log") }

    /// Manages the current user's bridge unless tests supply their own home and commands.
    init(
        userHome: URL = FileManager.default.homeDirectoryForCurrentUser,
        runCommand: @escaping (URL, [String], URL, TimeInterval?, Data?) async throws -> AppCommand.Result = {
            try await AppCommand.run(
                $0,
                arguments: $1,
                from: $2,
                timeout: $3,
                input: $4
            )
        }
    ) {
        self.userHome = userHome
        self.runCommand = runCommand
    }

    /// The operation that only reads the status.
    private static let refreshTitle = "Checking bridge"

    /// The change in progress, or nil while idle or only reading the status.
    var change: String? { operation == Self.refreshTitle ? nil : operation }

    /// The state of the service and the actions that apply to it.
    var status: ServiceStatus {
        ServiceStatus(
            installation: installation,
            snapshot: snapshot,
            isChecking: operation != nil,
            inApplications: inApplications,
            keepsRunning: keepsRunning
        )
    }

    /// Offers setup only when an installed service confirms it has no accounts or models.
    var needsFirstProvider: Bool {
        guard installation == .bundled, let snapshot else { return false }
        return snapshot.state == "running" && snapshot.modelsError == nil
            && snapshot.connections?.isEmpty == true && snapshot.models.isEmpty
    }

    /// The accounts and endpoints in use, as the last status that could read them listed them.
    var connections: [BridgeConnection] { knownConnections ?? [] }

    /// The configured models of one connection, including hidden ones.
    func models(of connection: BridgeConnection) -> [BridgeModel] {
        snapshot?.models.filter { $0.identity.account == connection.id } ?? []
    }

    /// How many models the picker shows, counting choices that are still being applied.
    var visibleModelCount: Int { snapshot?.models.filter(isVisible).count ?? 0 }

    /// The name of the account that offers a model. Unknown providers and accounts keep their identifier.
    func accountName(of model: DiscoveredModel.ID) -> String {
        accountName(model.account)
    }

    /// The name the user knows an account by. Unknown providers and accounts keep their identifier.
    func accountName(_ account: String) -> String {
        connections.first { $0.id == account }?.name
            ?? BridgeProvider.names[account]
            ?? account
    }

    var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.10"
    }

    var inApplications: Bool {
        let folder = app.deletingLastPathComponent().path
        return folder == "/Applications" || folder == userHome.appendingPathComponent("Applications").path
    }

    func refresh() async {
        guard operation == nil else { return }
        begin(Self.refreshTitle)
        defer { operation = nil }
        await readSnapshot()
    }

    func installOrMigrate() async {
        guard inApplications, installation != .bundled else { return }
        let migrating = installation == .previous
        await perform(
            title: migrating ? "Migrating bridge" : "Installing bridge",
            executable: URL(fileURLWithPath: "/bin/bash"),
            arguments: [script(migrating ? "migrate-app.sh" : "install.sh")],
            proving: .responding
        )
    }

    func restart() async {
        await runBridgeCommand("restart", title: "Restarting bridge", proving: .responding)
    }

    /// Starts the bridge and ends an intentional stop.
    func start() async {
        await runBridgeCommand("start", title: "Starting bridge", proving: .responding)
    }

    /// Stops the bridge until the user starts it again, including across login and app updates.
    func stop() async {
        await runBridgeCommand("stop", title: "Stopping bridge", proving: .notExpected)
    }

    /// Points Codex at the running bridge again, without interrupting its turns.
    func connectCodex() async {
        await runBridgeCommand(
            "connect",
            title: "Connecting Codex",
            explainsFailure: true
        )
    }

    /// Chooses whether the bridge starts at login and after an error, or only when the user starts it.
    ///
    /// Does not interrupt a running bridge, which applies the change to errors the next time it starts.
    /// - Returns: Whether the choice was saved.
    func setKeepsRunning(_ isOn: Bool) async -> Bool {
        await runBridgeCommand(
            "keep-running",
            title: "Saving startup choice",
            arguments: [isOn ? "on" : "off"],
            explainsFailure: true
        )
    }

    /// Moves the bridge and Codex's route to another local port. A running bridge restarts.
    ///
    /// - Returns: Whether the bridge uses the new port. After a failure it returns to the old one.
    func changePort(to port: Int) async -> Bool {
        await runBridgeCommand(
            "port",
            title: "Changing port",
            arguments: [String(port)],
            proving: snapshot?.state == "running" ? .responding : nil,
            explainsFailure: true
        )
    }

    /// Runs an action offered by `status`. The caller confirms a stop first.
    func perform(_ action: ServiceStatus.Action) async {
        switch action {
        case .install, .migrate: await installOrMigrate()
        case .start: await start()
        case .restart: await restart()
        case .connect: await connectCodex()
        case .stop: await stop()
        }
    }

    /// Reloads the bundled service after an app update unless the user had stopped it.
    func restartAfterUpdate() async {
        await refresh()
        guard operation == nil else { return }
        guard restartsAfterUpdate else { return }
        await restart()
    }

    /// Whether a fresh status confirms that this app's enabled bridge can be restarted after an update.
    var restartsAfterUpdate: Bool { installation == .bundled && snapshot?.enabled == true }

    /// Whether launchd records an intentional stop.
    var stoppedByUser: Bool { snapshot?.enabled == false }

    /// Models in the Codex picker, as the last status read them.
    var addedModels: Set<DiscoveredModel.ID> { snapshot?.addedModels ?? [] }

    /// Accounts the user turned off, or asked to turn off in a change that is still running.
    var disabledAccounts: Set<String> { Set(connections.filter { !isEnabled($0) }.map(\.id)) }

    /// Whether Codex is set up to use the bridge, as the last status read it, or nil when that is not known.
    var isCodexConnected: Bool? { snapshot?.connected }

    /// Whether `addedModels` can be relied on: no change is running and the last status read the models.
    var isModelListCurrent: Bool {
        guard operation == nil, let snapshot else { return false }
        return snapshot.modelsError == nil
    }

    /// Reads the status without changing anything. A check during a change, or one a change overtook, proves nothing.
    func checkHealth() async -> BridgeHealth {
        guard operation == nil else { return .inconclusive }
        let started = operations
        let installed = readInstallation()
        guard let current = try? await loadSnapshot(timeout: 15), started == operations, !Task.isCancelled else { return .inconclusive }
        installation = installed
        show(current)
        return BridgeHealth(
            installation: installed,
            snapshot: current
        )
    }

    /// Reads the provider catalogs, or the named account's alone, or nil when the bridge is busy or not installed.
    ///
    /// A check that ends without a report, such as after a timeout, says nothing about the sign-in, but a named
    /// account is reported as a failed check, so that it is no longer shown as working.
    /// - Parameter account: The only account to ask, or nil for every account that is turned on.
    func readCatalogs(of account: String?) async -> ModelCatalog.Report? {
        guard operation == nil, readInstallation() == .bundled else { return nil }
        let failed = ModelCatalog.Report(
            catalogs: [],
            problems: account.map { [failedCheck(of: $0)] } ?? []
        )
        return await discovery.run { [self] in
            do {
                // Each provider probe already has a 30-second limit of its own.
                let result = try await execute(runtime, arguments: [script("app-state.js"), "catalogs"] + [account].compactMap { $0 }, timeout: 120)
                return try JSONDecoder().decode(ModelCatalog.Report.self, from: Data(result.text.utf8))
            } catch {
                return failed
            }
        }
    }

    /// A failed check of an account, under the provider the last status lists it with.
    ///
    /// - Parameter account: The account's identifier. One the status does not list counts as a default login.
    private func failedCheck(of account: String) -> AccountProblem {
        let provider = connections.first(where: { $0.id == account })?.provider ?? account
        return AccountProblem(
            provider: provider,
            connection: provider == account ? nil : account,
            reason: .failed
        )
    }

    /// Adds one discovered model to the picker and leaves other new or hidden models out.
    func addModel(_ model: DiscoveredModel.ID) async {
        await addModels([model.model], from: model.account)
    }

    /// Adds only the given models of one account to the picker.
    ///
    /// - Returns: Whether they were added.
    @discardableResult
    func addModels(
        _ models: [String],
        from account: String
    ) async -> Bool {
        await runBridgeCommand(
            "add",
            title: models.count == 1 ? "Adding model" : "Adding models",
            arguments: [account] + models,
            explainsFailure: true
        )
    }

    /// Reads the bridge's usage record, which holds counts only.
    func readUsage() async -> Result<UsageRecord, UsageReadError> {
        guard let result = try? await execute(runtime, arguments: [script("app-state.js"), "usage"], timeout: 30) else {
            return .failure(UsageReadError(message: "Could not read the usage record. Try again."))
        }
        guard result.exitCode == 0 else {
            return .failure(UsageReadError(message: failureReason(in: result.text) ?? "Could not read the usage record. Try again."))
        }
        guard let record = try? JSONDecoder().decode(UsageRecord.self, from: Data(result.text.utf8)) else {
            return .failure(UsageReadError(message: "The usage record is from a different version of the bridge. Update Codex Bridge."))
        }
        return .success(record)
    }

    /// Pauses every metered and credit account in one change, once the monthly budget is reached.
    ///
    /// Waits for a running change first, then asks again whether the pause is still due, because the user may have
    /// changed the budget meanwhile. The bridge reads its own configuration, and the installation is read here, so
    /// the pause never depends on a status this app may not have read yet. A paused account is turned off and refuses
    /// its existing chats too, until the user turns it on in Providers.
    /// - Parameter isStillDue: Whether the budget still asks for the pause once nothing else runs.
    /// - Returns: Whether every paid account is paused. False when the pause was no longer due.
    func pausePaidAccounts(when isStillDue: () -> Bool) async -> Bool {
        await waitUntilIdle()
        guard isStillDue() else { return false }
        installation = readInstallation()
        return await runBridgeCommand(
            "account",
            title: "Pausing paid accounts",
            arguments: ["pause-paid"],
            explainsFailure: true
        )
    }

    /// Reads the running bridge's resources, or nil when they could not be read.
    func readDiagnostics() async -> BridgeDiagnostics? {
        guard
            let result = try? await execute(
                runtime,
                arguments: [script("app-state.js"), "diagnostics"],
                timeout: 10
            ),
            result.exitCode == 0
        else {
            return nil
        }
        return try? JSONDecoder().decode(BridgeDiagnostics.self, from: Data(result.text.utf8))
    }

    /// Reads the credit left on each OpenRouter account that is turned on, or nil when it could not be read.
    func readCredits() async -> [ProviderCredit]? {
        guard
            let result = try? await execute(
                runtime,
                arguments: [script("app-state.js"), "credits"],
                timeout: 30
            ),
            result.exitCode == 0,
            let report = try? JSONDecoder().decode([String: [ProviderCredit]].self, from: Data(result.text.utf8))
        else {
            return nil
        }
        return report["credits"] ?? []
    }

    /// Creates the redacted diagnostics report, or nil after logging why it could not be created.
    func exportDiagnostics() async -> Data? {
        do {
            let result = try await execute(
                runtime,
                arguments: [script("app-state.js"), "export"],
                timeout: 30
            )
            if result.exitCode == 0 { return Data(result.text.utf8) }
            _ = appendLog("Exporting diagnostics", details: result.text)
        } catch {
            _ = appendLog("Exporting diagnostics", details: error.localizedDescription)
        }
        return nil
    }

    /// Lists the supported command-line tools, or nil when they could not be looked up.
    func readTools() async -> [ProviderTool]? {
        guard let result = try? await execute(runtime, arguments: [script("app-state.js"), "tools"], timeout: 60) else { return nil }
        return try? JSONDecoder().decode(ProviderTool.Report.self, from: Data(result.text.utf8)).tools
    }

    /// Reads the providers an account can be added for, or nil when the bridge does not answer.
    func readProviders() async -> [ProviderListing]? {
        guard let result = try? await execute(runtime, arguments: [script("app-state.js"), "providers"], timeout: 30) else { return nil }
        return try? JSONDecoder().decode(ProviderListing.Report.self, from: Data(result.text.utf8)).providers
    }

    /// A provider's name. One without a connected account keeps its identifier unless it has its own login.
    func providerName(_ provider: String) -> String {
        BridgeProvider.names[provider]
            ?? connections.first { $0.provider == provider }?.providerName
            ?? provider
    }

    /// Whether an account is turned on, counting a choice that is still being applied.
    func isEnabled(_ connection: BridgeConnection) -> Bool {
        requestedAccountStates[connection.id] ?? connection.isEnabled
    }

    /// Offers an account's models to Codex again, or takes them all out. Existing chats keep working.
    func setEnabled(
        _ enabled: Bool,
        of connection: BridgeConnection
    ) async {
        guard operation == nil, isEnabled(connection) != enabled else { return }
        requestedAccountStates[connection.id] = enabled
        await runBridgeCommand(
            "account",
            title: enabled ? "Turning on \(connection.name)" : "Turning off \(connection.name)",
            arguments: [enabled ? "enable" : "disable", connection.id],
            explainsFailure: true
        )
        requestedAccountStates[connection.id] = nil
    }

    /// Creates an account with its own empty login.
    ///
    /// - Returns: The new account's identifier, or nil when it was not created.
    func addAccount(
        provider: String,
        name: String
    ) async -> String? {
        await runAccountAdd(
            title: "Adding account",
            arguments: [provider, name]
        )
    }

    /// Creates an API account. Its key reaches the bridge on standard input, never in the arguments, which other processes can read.
    ///
    /// - Parameter baseUrl: The address the user gave or chose, or nil for a provider with a single one.
    /// - Parameter modelNames: The models the user named, separated by commas, or nil when the provider lists them.
    /// - Parameter isThroughTool: Whether the key is for the provider's command-line tool, which would otherwise sign in.
    /// - Returns: The new account's identifier, or nil when it was not created.
    func addApiAccount(
        provider: String,
        name: String,
        baseUrl: String?,
        modelNames: String? = nil,
        isThroughTool: Bool = false,
        apiKey: String
    ) async -> String? {
        await runAccountAdd(
            title: "Adding provider",
            arguments: [provider, name] + [baseUrl].compactMap { $0 } + (modelNames.map { ["--models", $0] } ?? []) + (isThroughTool ? ["--api-key"] : []),
            input: Data(apiKey.utf8)
        )
    }

    /// Runs `codexbridge account add` and returns the identifier it printed for the account it created.
    ///
    /// The command names the account itself, so the result never depends on a status read before or after it.
    /// - Returns: The new account's identifier, or nil when it was not created or not named.
    private func runAccountAdd(
        title: String,
        arguments: [String],
        input: Data? = nil
    ) async -> String? {
        guard installation == .bundled else { return nil }
        guard
            let output = await perform(
                title: title,
                executable: runtime,
                arguments: [script("codexbridge.js"), "account", "add"] + arguments,
                input: input,
                proving: nil,
                explainsFailure: true
            )
        else {
            return nil
        }
        guard let created = Self.createdAccount(in: output) else {
            issue = "The account was added, but the bridge did not say which one. Check Providers."
            return nil
        }
        return created
    }

    /// The identifier on the `Account ID:` line that `codexbridge account add` prints, or nil when there is none.
    static func createdAccount(in output: String) -> String? {
        let prefix = "Account ID: "
        return output.split(whereSeparator: \.isNewline)
            .last { $0.hasPrefix(prefix) }
            .map { $0.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces) }
    }

    /// Replaces an API account's key. The key reaches the bridge on standard input, never in the arguments.
    ///
    /// - Returns: Whether the bridge saved it.
    func replaceApiKey(
        of connection: BridgeConnection,
        with apiKey: String
    ) async -> Bool {
        await runBridgeCommand(
            "account",
            title: "Replacing API key",
            arguments: ["key", connection.id],
            input: Data(apiKey.utf8),
            explainsFailure: true
        )
    }

    /// Replaces the models an account names itself.
    ///
    /// - Parameter names: The names, separated by commas.
    /// - Returns: Whether the bridge saved them.
    func replaceModelNames(
        of connection: BridgeConnection,
        with names: String
    ) async -> Bool {
        await runBridgeCommand(
            "account",
            title: "Saving model names",
            arguments: ["models", connection.id, names],
            explainsFailure: true
        )
    }

    /// Removes an account and its models. Its login stays in the CLI.
    ///
    /// - Returns: Whether it was removed.
    func removeAccount(_ account: String) async -> Bool {
        await runBridgeCommand(
            "account",
            title: "Removing account",
            arguments: ["remove", account],
            explainsFailure: true
        )
    }

    /// Uses a command-line tool installed where discovery does not look.
    ///
    /// - Returns: Whether the bridge accepted it.
    func locateTool(at file: URL) async -> Bool {
        await runBridgeCommand(
            "locate",
            title: "Choosing command-line tool",
            arguments: [file.path],
            explainsFailure: true
        )
    }

    /// The command that opens the CLI's own sign-in for an account. It needs a terminal.
    func signInCommand(
        for account: String,
        host: String? = nil
    ) -> (executable: URL, arguments: [String]) {
        (runtime, [script("codexbridge.js"), "sign-in", account] + [host].compactMap { $0 })
    }

    /// Returns once no operation is running. Another one can still start before the caller acts.
    func waitUntilIdle() async {
        while operation != nil && !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
    }

    /// Changes a model's name in the picker, or restores the original one when the name is empty.
    ///
    /// - Returns: False when another operation is running, in which case nothing changed.
    func rename(
        _ model: BridgeModel,
        to name: String
    ) async -> Bool {
        guard operation == nil, installation == .bundled else { return false }
        await runBridgeCommand(
            "rename",
            title: "Renaming model",
            arguments: [model.id, name]
        )
        return true
    }

    /// Whether models can be shown or hidden now. A choice made while another is applied waits for it.
    var canChangeVisibility: Bool { installation == .bundled && (operation == nil || isChangingVisibility) }

    /// Whether one route can be shown or hidden now. An account that is turned off keeps all its models out.
    func canChangeVisibility(of route: BridgeModel) -> Bool {
        canChangeVisibility && isAccountEnabled(route.identity.account)
    }

    /// Whether an account offers its models to Codex. Unknown accounts do.
    func isAccountEnabled(_ account: String) -> Bool {
        connections.first { $0.id == account }.map(isEnabled) ?? true
    }

    /// Whether picker choices are still being applied.
    private var isChangingVisibility: Bool { !requestedVisibility.isEmpty }

    /// Whether the picker shows a model, counting a choice that is still being applied.
    func isVisible(_ model: BridgeModel) -> Bool {
        requestedVisibility[model.id] ?? model.visible
    }

    /// Shows or hides a model in the picker.
    ///
    /// Takes effect on screen at once. A choice that fails reverts when the status is read again.
    func setVisibility(
        _ visible: Bool,
        of model: BridgeModel
    ) {
        guard canChangeVisibility, isVisible(model) != visible else { return }
        let applying = isChangingVisibility
        requestedVisibility[model.id] = visible
        pendingVisibility[model.id] = visible
        if applying { return }
        begin("Updating models")
        visibilityTask = Task { await applyVisibility() }
    }

    /// Runs the requested changes, including those made meanwhile, then refreshes the status.
    private func applyVisibility() async {
        await discovery.cancel()
        repeat {
            while let (id, visible) = pendingVisibility.popFirst() {
                await runLogged(
                    visible ? "Showing \(id)" : "Hiding \(id)",
                    executable: runtime,
                    arguments: [script("codexbridge.js"), visible ? "show" : "hide", id]
                )
            }
            await readSnapshot()
        } while !pendingVisibility.isEmpty
        requestedVisibility = [:]
        operation = nil
    }

    func openLog() {
        if !FileManager.default.fileExists(atPath: log.path) {
            issue = "A bridge log has not been created yet."
        } else if !NSWorkspace.shared.open(log) {
            issue = "Could not open the bridge log."
        }
    }

    /// Selects the log in the Finder.
    func revealLog() {
        if !FileManager.default.fileExists(atPath: log.path) {
            issue = "A bridge log has not been created yet."
            return
        }
        NSWorkspace.shared.activateFileViewerSelecting([log])
    }

    private func script(_ name: String) -> String {
        bridgeDirectory.appendingPathComponent("scripts/\(name)").path
    }

    /// Runs a bundled bridge command.
    ///
    /// - Parameter input: Data for the command's standard input.
    /// - Parameter health: What the command's own verification proves when it succeeds.
    /// - Parameter explainsFailure: Whether the command's error message is meant for the user.
    /// - Returns: Whether the command ran and succeeded.
    @discardableResult
    private func runBridgeCommand(
        _ command: String,
        title: String,
        arguments: [String] = [],
        input: Data? = nil,
        proving health: BridgeHealth? = nil,
        explainsFailure: Bool = false
    ) async -> Bool {
        // A bridge installed from a checkout can be started here, because its own command may predate Start.
        guard installation == .bundled || (installation == .previous && command == "start") else { return false }
        return await perform(
            title: title,
            executable: runtime,
            arguments: [script("codexbridge.js"), command] + arguments,
            input: input,
            proving: health,
            explainsFailure: explainsFailure
        ) != nil
    }

    /// Runs one change at a time, then refreshes the status.
    ///
    /// - Parameter health: What the command's own verification proves when it succeeds. The bridge may have
    ///   changed again by the time the status is read. Nil for a command that does not change the service.
    /// - Parameter explainsFailure: Whether the command's error message is meant for the user.
    /// - Returns: What the command printed when it ran and succeeded, or nil otherwise.
    @discardableResult
    private func perform(
        title: String,
        executable: URL,
        arguments: [String],
        input: Data? = nil,
        proving health: BridgeHealth?,
        explainsFailure: Bool = false
    ) async -> String? {
        guard operation == nil else { return nil }
        begin(title)
        defer { operation = nil }
        if health != nil { serviceChangeObserver?() }
        await discovery.cancel()
        let output = await runLogged(
            title,
            executable: executable,
            arguments: arguments,
            input: input,
            explainsFailure: explainsFailure
        )
        if output != nil, let health { healthObserver?(health) }
        await readSnapshot()
        return output
    }

    /// Marks the start of an operation, which its caller ends.
    private func begin(_ title: String) {
        operation = title
        operations += 1
        issue = nil
    }

    /// Runs a command, logs its output and reports a failure in the panel.
    ///
    /// - Parameter explainsFailure: Whether the last line of the output tells the user what to do.
    /// - Returns: What the command printed when it succeeded, or nil when it failed.
    @discardableResult
    private func runLogged(
        _ title: String,
        executable: URL,
        arguments: [String],
        input: Data? = nil,
        explainsFailure: Bool = false
    ) async -> String? {
        do {
            let result = try await execute(
                executable,
                arguments: arguments,
                input: input
            )
            let logged = appendLog(title, details: "Exit status \(result.exitCode)\n\(result.text)")
            if result.exitCode == 0 { return result.text }
            let reason = explainsFailure ? failureReason(in: result.text) : nil
            issue = reason ?? failureMessage("Action failed", logged: logged)
        } catch {
            let logged = appendLog(title, details: error.localizedDescription)
            issue = failureMessage("Action failed", logged: logged)
        }
        return nil
    }

    /// Publishes a status and remembers the accounts it lists.
    private func show(_ current: BridgeSnapshot) {
        let shown = current.keepingAccounts(knownConnections)
        snapshot = shown
        knownConnections = shown.connections
    }

    private func readSnapshot() async {
        installation = readInstallation()
        keepsRunning = readAgent()?["KeepAlive"] as? Bool ?? true
        do {
            let current = try await loadSnapshot()
            show(current)
            healthObserver?(
                BridgeHealth(
                    installation: installation,
                    snapshot: current
                )
            )
            if let error = current.modelsError {
                let logged = appendLog("Checking bridge", details: error)
                issue = issue ?? failureMessage("Could not read the model configuration", logged: logged)
            }
        } catch {
            snapshot = nil
            let logged = appendLog("Checking bridge", details: error.localizedDescription)
            issue = issue ?? failureMessage("Could not read bridge status", logged: logged)
        }
    }

    /// Reads the saved LaunchAgent, or nil when there is none that can be read.
    private func readAgent() -> [String: Any]? {
        let plist = userHome.appendingPathComponent("Library/LaunchAgents/com.codex-claude-bridge.plist")
        guard let data = try? Data(contentsOf: plist) else { return nil }
        return try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    }

    /// Compares the saved LaunchAgent with the copy of the bridge in this app.
    private func readInstallation() -> Installation {
        guard let args = readAgent()?["ProgramArguments"] as? [String], args.count > 1 else { return .missing }
        let server = URL(fileURLWithPath: args[1]).resolvingSymlinksInPath()
        let bundled = bridgeDirectory.appendingPathComponent("src/server.js").resolvingSymlinksInPath()
        return server.path == bundled.path ? .bundled : .previous
    }

    /// Runs the bundled status script, which makes the bounded and authenticated health check.
    ///
    /// - Parameter timeout: Seconds before an unattended check gives up.
    /// - Throws: `BridgeStatusError` with the script's message when the status could not be read.
    private func loadSnapshot(timeout: TimeInterval? = nil) async throws -> BridgeSnapshot {
        let result = try await execute(runtime, arguments: [script("app-state.js")], timeout: timeout)
        guard result.exitCode == 0 else { throw BridgeStatusError(message: result.text) }
        return try JSONDecoder().decode(BridgeSnapshot.self, from: Data(result.text.utf8))
    }

    /// Finds the message a command wrote for the user.
    ///
    /// Service scripts mark it with `Error:`, because they can report a recovery after it. Other commands end with it.
    private func failureReason(in output: String) -> String? {
        let prefix = "Error: "
        let lines = output.split(whereSeparator: \.isNewline)
        if let marked = lines.last(where: { $0.hasPrefix(prefix) }) { return String(marked.dropFirst(prefix.count)) }
        return lines.last.map(String.init)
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

    private func execute(
        _ executable: URL,
        arguments: [String],
        timeout: TimeInterval? = nil,
        input: Data? = nil
    ) async throws -> AppCommand.Result {
        try await runCommand(executable, arguments, bridgeDirectory, timeout, input)
    }
}
