import Foundation

/// The steps that connect an account and choose its first models.
///
/// Nothing reaches Codex before the last step. An account created here is removed again if the user cancels.
@MainActor
final class AddProviderFlow: ObservableObject {
    /// The steps, in order.
    enum Step: Int, CaseIterable {
        /// How to reach the models.
        case method = 1

        /// Which tool or account to use.
        case connect

        /// Which models to add.
        case models

        /// The name shown in the header.
        var title: String {
            switch self {
            case .method: return "Method"
            case .connect: return "Connect"
            case .models: return "Models"
            }
        }
    }

    /// How the bridge reaches the models.
    enum Method {
        /// A signed-in command-line tool.
        case cli

        /// NVIDIA's hosted API, which has its own address.
        case nim

        /// An OpenAI-compatible API at an address the user gives.
        case custom

        /// OpenRouter, which has its own address.
        case openRouter

        /// The bridge's provider for an API method, or nil for a command-line tool, whose provider is the tool's.
        var apiProvider: String? {
            switch self {
            case .cli: return nil
            case .nim: return "nim"
            case .custom: return "custom"
            case .openRouter: return "openrouter"
            }
        }

        /// Whether it is one of the direct APIs, which share one choice in the first step.
        var isDirectApi: Bool { self == .nim || self == .custom }

        /// The name offered for a new account, or nil when only the user can name it.
        var suggestedName: String? {
            switch self {
            case .nim: return "NVIDIA NIM"
            case .openRouter: return "OpenRouter"
            case .cli, .custom: return nil
            }
        }
    }

    /// The visible step.
    @Published var step = Step.method

    /// How the bridge reaches the models.
    @Published private(set) var method = Method.cli

    /// The address of a custom API. A change needs another test of the connection, and a key typed or sent for
    /// another server must be typed again: it is never sent to another server unasked.
    @Published var apiBaseUrl = "" {
        didSet {
            if apiBaseUrl == oldValue { return }
            if let keyOrigin, Self.origin(of: apiBaseUrl) != keyOrigin { apiKey = "" }
            forgetApiTest()
        }
    }

    /// The API key the user typed. It is kept only until the flow ends, and reaches the bridge on standard input.
    ///
    /// A change needs another test of the connection.
    @Published var apiKey = "" {
        didSet {
            if apiKey == oldValue { return }
            keyOrigin = apiKey.isEmpty ? nil : Self.origin(of: apiBaseUrl)
            forgetApiTest()
        }
    }

    /// The server the key on screen was typed or last sent for, or nil when it was typed before a valid address.
    ///
    /// A key typed before any address belongs to no server yet, so typing the address keeps it. It belongs to the
    /// address once the user confirms it, by leaving the field or by a test.
    private var keyOrigin: String?

    /// The supported tools, or nil until they have been looked up.
    @Published private(set) var tools: [ProviderTool]?

    /// The provider of the chosen tool.
    @Published private(set) var provider: String?

    /// The account being connected, or nil while a new one still needs a name.
    @Published private(set) var account: String?

    /// The name of a new account. For an API account, a change needs another test of the connection.
    @Published var accountName = "" {
        didSet { if accountName != oldValue { forgetApiTest() } }
    }

    /// Identifiers of the models to add.
    @Published var chosenModels: Set<String> = []

    /// Why the last action failed.
    @Published private(set) var issue: String?

    /// Whether an action is running.
    @Published private(set) var isBusy = false

    /// The account created here, until its models are added.
    private var createdAccount: String?

    /// Changes the bridge configuration.
    private let bridge: BridgeController

    /// Knows whether accounts are signed in and what they offer.
    private let monitor: BridgeMonitor

    /// Opens the CLI's sign-in.
    private let signIn: AccountSignIn

    /// Forgets the balance and the problem of an account removed here.
    private let alerts: ProviderAlerts

    /// Starts at the first step without reading anything.
    init(services: AppServices) {
        bridge = services.bridge
        monitor = services.monitor
        signIn = services.signIn
        alerts = services.alerts
    }

    /// The chosen tool.
    var tool: ProviderTool? { tools?.first { $0.provider == provider } }

    /// Whether the bridge already uses a provider's default login.
    func isAdded(_ provider: String) -> Bool {
        bridge.connections.contains { $0.id == provider }
    }

    /// Whether a tool can provide an account that is not in use yet.
    func canChoose(_ tool: ProviderTool) -> Bool {
        tool.path != nil && (tool.multipleAccounts || !isAdded(tool.provider))
    }

    /// Whether the account answered, so its models can be listed.
    var isConnected: Bool { account.map { monitor.accountStates[$0] == .signedIn } ?? false }

    /// The models the connected account offers, with what API routes report about them.
    var offeredModels: [ModelCatalog.Entry] {
        monitor.catalogs.first { $0.account == account }?.models ?? []
    }

    /// Whether the API step has what a test of the connection needs.
    var canConnectApi: Bool {
        let hasAddress = method != .custom || !apiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return method != .cli && hasAddress && !accountName.trimmingCharacters(in: .whitespaces).isEmpty && !apiKey.isEmpty
    }

    /// Chooses how to reach the models, and removes an account created for another method.
    ///
    /// The key and the address belong to the method they were typed for, so they are cleared. The method stays
    /// when the account created for it could not be removed, and `issue` explains.
    func choose(method: Method) async {
        if isBusy || method == self.method { return }
        if let account { signIn.stop(account) }
        isBusy = true
        let discarded = await discardCreatedAccount()
        isBusy = false
        guard discarded else { return }
        forgetCheckedLogin()
        // A name the user typed stays. One the flow suggested belongs to the method it was suggested for.
        if accountName.isEmpty || accountName == self.method.suggestedName { accountName = method.suggestedName ?? "" }
        apiKey = ""
        apiBaseUrl = ""
        self.method = method
        issue = nil
        chosenModels = []
        provider = method.apiProvider
        account = nil
    }

    /// Saves the API account with its key, then lists its models, which tests the connection.
    ///
    /// An account created by an earlier test is removed first, so the account always has the name, address and key on screen.
    func connectApi() async {
        guard let provider = method.apiProvider, canConnectApi, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        guard await discardCreatedAccount() else { return }
        await bridge.waitUntilIdle()
        keyOrigin = Self.origin(of: method == .custom ? apiBaseUrl : "")
        guard
            let created = await bridge.addApiAccount(
                provider: provider,
                name: accountName,
                baseUrl: method == .custom ? apiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines) : nil,
                apiKey: apiKey
            )
        else {
            issue = bridge.issue ?? "Could not add the provider."
            return
        }
        createdAccount = created
        account = created
        await checkAccount()
    }

    /// Looks up the installed tools and selects the first one that is not in use.
    func loadTools() async {
        guard let found = await bridge.readTools() else {
            issue = "Could not look for command-line tools. Try again."
            tools = tools ?? []
            return
        }
        tools = found
        if method == .cli, provider == nil, let first = found.first(where: { $0.path != nil && !isAdded($0.provider) }) {
            await choose(first)
        }
    }

    /// Chooses a tool. Its default login is used unless the bridge already has it.
    func choose(_ tool: ProviderTool) async {
        if isBusy || !canChoose(tool) || (provider == tool.provider && createdAccount != nil) { return }
        if let account { signIn.stop(account) }
        isBusy = true
        let discarded = await discardCreatedAccount()
        isBusy = false
        guard discarded else { return }
        forgetCheckedLogin()
        issue = nil
        chosenModels = []
        provider = tool.provider
        account = isAdded(tool.provider) ? nil : tool.provider
        await checkAccount()
    }

    /// Asks the CLI again whether the account is signed in.
    func checkAccount() async {
        if let account { _ = await monitor.checkAccount(account) }
    }

    /// Creates a separate account with the entered name and opens its sign-in.
    ///
    /// An account created earlier in the flow, which a cancel could not remove, is removed first. Nothing is created
    /// while it remains, so the flow never leaves an account behind unseen.
    func createAccount() async {
        guard let provider, account == nil, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        guard await discardCreatedAccount() else { return }
        await bridge.waitUntilIdle()
        guard let created = await bridge.addAccount(provider: provider, name: accountName) else {
            issue = bridge.issue ?? "Could not add the account."
            return
        }
        createdAccount = created
        account = created
        signIn.start(created)
    }

    /// Opens the sign-in of the account being connected.
    func openSignIn() {
        if let account { signIn.start(account) }
    }

    /// Uses a tool installed in an unusual place.
    func locateTool(at file: URL) async {
        if isBusy { return }
        isBusy = true
        issue = nil
        await bridge.waitUntilIdle()
        let isSaved = await bridge.locateTool(at: file)
        if !isSaved { issue = bridge.issue ?? "Could not use this tool." }
        isBusy = false
        if isSaved { await loadTools() }
    }

    /// Adds the chosen models to Codex.
    ///
    /// - Returns: The connected account, or nil when it failed and the step stays open.
    func addModels() async -> String? {
        guard let account, !chosenModels.isEmpty, !isBusy else { return nil }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        await bridge.waitUntilIdle()
        let models = offeredModels.map(\.model).filter(chosenModels.contains)
        guard await bridge.addModels(models, from: account) else {
            issue = bridge.issue ?? "Could not add the models."
            return nil
        }
        createdAccount = nil
        apiKey = ""
        signIn.stop(account)
        return account
    }

    /// Ends the flow and removes an account that never got a model.
    ///
    /// - Returns: Whether the flow can close. It stays open, with `issue` explaining, when the account it created
    ///   could not be removed, so that the account is never left behind unseen, and while another action runs.
    @discardableResult
    func cancel() async -> Bool {
        if isBusy { return false }
        isBusy = true
        defer { isBusy = false }
        apiKey = ""
        if let account { signIn.stop(account) }
        guard await discardCreatedAccount() else { return false }
        forgetCheckedLogin()
        return true
    }

    /// Forgets what the check of a provider's default login found when its models were never added, so that a flow
    /// that moves on or ends leaves nothing offered in the app.
    private func forgetCheckedLogin() {
        guard let account, createdAccount == nil, BridgeProvider.names[account] != nil, !isAdded(account) else { return }
        monitor.forget(account)
    }

    /// Binds a key typed before the address to the server the address names now, so that changing the address to
    /// another server afterwards asks for the key again. The view calls it when the user leaves the address field.
    func confirmAddress() {
        if keyOrigin == nil, !apiKey.isEmpty { keyOrigin = Self.origin(of: apiBaseUrl) }
    }

    /// The server an address points to, as scheme, host and port, or nil when the address names none.
    ///
    /// A key belongs to a server, not to one path on it, so editing the path keeps the key.
    /// - Parameter address: The address as typed, with spaces around it allowed.
    static func origin(of address: String) -> String? {
        guard
            let components = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
            let scheme = components.scheme?.lowercased(),
            let host = components.host?.lowercased(),
            !host.isEmpty
        else {
            return nil
        }
        let port = components.port ?? (scheme == "https" ? 443 : scheme == "http" ? 80 : nil)
        return "\(scheme)://\(host)\(port.map { ":\($0)" } ?? "")"
    }

    /// Forgets the test of an API connection once a detail it used changes, so the next step waits for a new test.
    ///
    /// The account that test created stays known, so the next test or a cancel removes it.
    private func forgetApiTest() {
        guard method.apiProvider != nil, account != nil else { return }
        account = nil
        chosenModels = []
    }

    /// Removes the account created here. A login saved by the CLI stays where the CLI put it.
    ///
    /// - Returns: Whether no account created here remains. On failure the account is kept for another try, and
    ///   `issue` explains.
    @discardableResult
    private func discardCreatedAccount() async -> Bool {
        guard let created = createdAccount else { return true }
        account = nil
        signIn.stop(created)
        await bridge.waitUntilIdle()
        // Kept until the bridge confirms the removal, so a failed one can be tried again.
        guard await bridge.removeAccount(created) else {
            issue = bridge.issue ?? "Could not remove the account added here. Try again, or remove it in Providers."
            return false
        }
        createdAccount = nil
        monitor.forget(created)
        await alerts.forget(created)
        return true
    }
}
