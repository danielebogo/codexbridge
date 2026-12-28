import Foundation

/// The steps that connect an account and choose its first models.
///
/// Nothing reaches Codex before the last step. An account created here is removed again if the user cancels.
@MainActor
final class AddProviderFlow: ObservableObject {
    /// The steps, in order.
    enum Step: Int, CaseIterable {
        /// Who answers.
        case provider = 1

        /// Which account to use.
        case connect

        /// Which models to add.
        case models

        /// The name shown in the header.
        var title: String {
            switch self {
            case .provider: return "Provider"
            case .connect: return "Connect"
            case .models: return "Models"
            }
        }
    }

    /// The visible step.
    @Published var step = Step.provider

    /// The providers to choose from, or nil until they have been read.
    @Published private(set) var providers: [ProviderListing]?

    /// The chosen provider, or nil until the user chooses one.
    @Published private(set) var choice: ProviderListing?

    /// Whether a provider with a command-line tool connects with an API key instead of its subscription.
    @Published private(set) var isUsingKey = false

    /// The address the user gives, or the one chosen among the provider's own. A change needs another test of the connection, and a key typed or sent for
    /// another server must be typed again: it is never sent to another server unasked.
    @Published var apiBaseUrl = "" {
        didSet {
            if apiBaseUrl == oldValue { return }
            if let keyOrigin, Self.origin(of: apiBaseUrl) != keyOrigin { apiKey = "" }
            forgetApiTest()
        }
    }

    /// Why the chosen provider never accepts the key on screen, or nil when it may.
    var keyRefusal: String? { isUsingKey ? choice?.apiKey?.refusal(of: apiKey) : nil }

    /// Why the host on screen cannot be used, or nil when it may.
    var hostRefusal: String? { choice?.host?.refusal(of: apiBaseUrl) }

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

    /// The models the user names, separated by commas, for a provider that does not list them.
    ///
    /// A change needs another test of the connection.
    @Published var modelNames = "" {
        didSet { if modelNames != oldValue { forgetApiTest() } }
    }

    /// The supported tools, or nil until they have been looked up.
    @Published private(set) var tools: [ProviderTool]?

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

    /// The name the flow offered for the chosen provider, or nil when only the user can name the account.
    private(set) var suggestedName: String?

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

    /// The chosen provider's identifier.
    var provider: String? { choice?.id }

    /// The command-line tool the chosen provider runs through, or nil for an API and until the tools are known.
    var tool: ProviderTool? { tools?.first { $0.provider == provider } }

    /// Whether the chosen provider needs a test with an API key.
    private var usesApi: Bool { choice.map { !$0.usesCommandLineTool || isUsingKey } ?? false }

    /// Whether the bridge already uses a provider's default login.
    func isAdded(_ provider: String) -> Bool {
        bridge.connections.contains { $0.id == provider }
    }

    /// Whether the chosen tool can add a login apart from its default one.
    var canAddSeparateLogin: Bool { tool.map { $0.path != nil && $0.multipleAccounts } ?? false }

    /// Whether the account answered, so its models can be listed, and its login is for the host on screen.
    var isConnected: Bool { account.map { monitor.accountStates[$0] == .signedIn } ?? false && !isLoginForAnotherHost && hostRefusal == nil }

    /// Whether the user typed a host that the account's login is not known to belong to.
    ///
    /// The tool does not say where its own login is signed in, so only an empty host uses that one. A login whose
    /// sign-in the app opened belongs to that host, even before it succeeds: its Terminal window can still finish.
    var isLoginForAnotherHost: Bool {
        guard choice?.host != nil, !isUsingKey, let account else { return false }
        guard let opened = signIn.host(of: account) else { return !isBlank(apiBaseUrl) && monitor.accountStates[account] == .signedIn }
        return opened != signInHost
    }

    /// The models the connected account offers, with what API routes report about them.
    var offeredModels: [ModelCatalog.Entry] {
        monitor.catalogs.first { $0.account == account }?.models ?? []
    }

    /// Whether the key could not be proved, for example because the provider lists its models to anyone.
    var isKeyUnproved: Bool { account.map(monitor.isKeyUnproved) ?? false }

    /// Whether the API step has what a test of the connection needs.
    var canConnectApi: Bool { usesApi && missingDetail == nil }

    /// What a test of the connection still needs, or nil when nothing is missing.
    var missingDetail: String? {
        guard let choice else { return nil }
        if isUsingKey, tool?.path == nil { return tools == nil ? "Looking for \(choice.name)…" : "Install \(choice.name) first." }
        if isBlank(accountName) { return "Enter a name first." }
        if let address = choice.address, isBlank(apiBaseUrl) { return "Enter the \(address.label == "Base URL" ? address.label : address.label.lowercased()) first." }
        if apiKey.isEmpty { return "Enter the \((isUsingKey ? choice.apiKey?.label?.lowercased() : nil) ?? "API key") first." }
        if hostRefusal != nil { return "Enter another \(choice.host?.label ?? "host") first." }
        if keyRefusal != nil { return "Enter another \(choice.apiKey?.label?.lowercased() ?? "API key") first." }
        if let names = choice.modelNames, isBlank(modelNames) { return "Enter the \(names.label.lowercased()) first." }
        return nil
    }

    /// Chooses who answers, and removes an account created for another provider.
    ///
    /// The key, the address and the model names belong to the provider they were typed for, so they are cleared. The
    /// choice stays when the account created for it could not be removed, and `issue` explains.
    func choose(_ listing: ProviderListing) async {
        if listing.id != choice?.id { await start(with: listing, usingKey: false) }
    }

    /// Chooses between the subscription and the API key of a provider that takes both, and removes an account created
    /// for the other one. The key on screen is cleared.
    func connect(withKey isKey: Bool) async {
        guard let choice, choice.apiKey != nil, isKey != isUsingKey else { return }
        await start(with: choice, usingKey: isKey)
    }

    /// Clears what was typed for the previous choice and starts again with this one.
    private func start(
        with listing: ProviderListing,
        usingKey isKey: Bool
    ) async {
        if isBusy { return }
        if let account { signIn.stop(account) }
        isBusy = true
        let discarded = await discardCreatedAccount()
        isBusy = false
        guard discarded else { return }
        forgetCheckedLogin()
        // A name the user typed stays. One the flow suggested belongs to the provider it was suggested for.
        if accountName.isEmpty || accountName == suggestedName { accountName = "" }
        account = nil
        choice = listing
        isUsingKey = isKey
        suggestedName = suggestion(for: listing)
        if accountName.isEmpty { accountName = suggestedName ?? "" }
        apiKey = ""
        apiBaseUrl = listing.endpoints?.first?.baseUrl ?? ""
        modelNames = ""
        issue = nil
        chosenModels = []
        await useDefaultLogin()
    }

    /// The name offered for a new account: the provider's, numbered when an account already has it.
    ///
    /// A custom API and a separate login of a tool get none, because only the user can tell them apart. A tool's key
    /// gets the name its provider suggests.
    private func suggestion(for listing: ProviderListing) -> String? {
        guard let name = isUsingKey ? listing.apiKey?.accountName : listing.usesCommandLineTool || listing.isCustom ? nil : listing.name else { return nil }
        let used = Set(bridge.connections.map { $0.name.lowercased() })
        return ([name] + (2...99).map { "\(name) \($0)" }).first { !used.contains($0.lowercased()) }
    }

    /// Uses the login the chosen tool already has, unless the bridge has it or the tool is missing.
    private func useDefaultLogin() async {
        guard !isUsingKey, let tool, tool.path != nil, account == nil, createdAccount == nil, !isAdded(tool.provider) else { return }
        account = tool.provider
        // A sign-in opened earlier, perhaps before the user changed the method, still binds this login to its host.
        if let host = signIn.host(of: tool.provider), host != choice?.host?.example { apiBaseUrl = host }
        await checkAccount()
    }

    /// Leaves the tool's default login alone and asks for the name of a separate one.
    ///
    /// A login created here for another host is left too, and removed before the next one is created.
    func startSeparateLogin() {
        guard canAddSeparateLogin, !isBusy, createdAccount == nil || isLoginForAnotherHost else { return }
        if let account { signIn.stop(account) }
        forgetCheckedLogin()
        account = nil
        issue = nil
        chosenModels = []
    }

    /// Whether a text has nothing but spaces.
    private func isBlank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Saves the API account with its key, then lists its models, which tests the connection.
    ///
    /// An account created by an earlier test is removed first, so the account always has the name, address and key on screen.
    func connectApi() async {
        guard let choice, canConnectApi, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        guard await discardCreatedAccount() else { return }
        await bridge.waitUntilIdle()
        let address = apiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        // An empty host stands for the provider's own, which the key is now sent to.
        keyOrigin = Self.origin(of: address.isEmpty ? choice.host?.example ?? "" : address)
        guard
            let created = await bridge.addApiAccount(
                provider: choice.id,
                name: accountName,
                baseUrl: address.isEmpty ? nil : address,
                modelNames: choice.modelNames == nil ? nil : modelNames,
                isThroughTool: isUsingKey,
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

    /// Reads the providers, then looks up the installed tools. Nothing is chosen for the user.
    func load() async {
        guard let listed = await bridge.readProviders() else {
            issue = "Could not read the list of providers. Close this window and try again."
            providers = providers ?? []
            return
        }
        providers = listed
        await loadTools()
    }

    /// Looks up the installed tools, and checks the login of the one the chosen provider needs.
    func loadTools() async {
        guard let found = await bridge.readTools() else {
            issue = "Could not look for command-line tools. Try again."
            tools = tools ?? []
            return
        }
        tools = found
        await useDefaultLogin()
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
        guard let provider, canAddSeparateLogin, account == nil, hostRefusal == nil, !isBusy else { return }
        let name = accountName
        isBusy = true
        defer { isBusy = false }
        issue = nil
        guard await discardCreatedAccount() else { return }
        await bridge.waitUntilIdle()
        guard let created = await bridge.addAccount(provider: provider, name: name) else {
            issue = bridge.issue ?? "Could not add the account."
            return
        }
        createdAccount = created
        account = created
        openSignIn()
    }

    /// Opens the sign-in of the account being connected, unless one was opened for another host.
    func openSignIn() {
        guard let account, !isLoginForAnotherHost, hostRefusal == nil else { return }
        signIn.start(
            account,
            host: signInHost
        )
    }

    /// The name of the server to sign in to, however it was typed, or nil for a provider that has only one.
    private var signInHost: String? {
        guard let own = choice?.host?.example else { return nil }
        return Self.origin(of: apiBaseUrl).flatMap { URLComponents(string: $0)?.host } ?? own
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
    /// Nothing is added when the provider stopped offering one of them: `issue` names it, and the rest stays chosen.
    /// - Returns: The connected account, or nil when it failed and the step stays open.
    func addModels() async -> String? {
        guard let account, !chosenModels.isEmpty, !isBusy else { return nil }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        await bridge.waitUntilIdle()
        let offered = offeredModels.map(\.model)
        let withdrawn = chosenModels.subtracting(offered)
        // The list can change while it is on screen. A model it no longer shows could not be taken out by hand.
        if !withdrawn.isEmpty {
            chosenModels.subtract(withdrawn)
            issue = "No longer offered: \(withdrawn.sorted().joined(separator: ", ")). Check your choice, then add the models again."
            return nil
        }
        let models = offered.filter(chosenModels.contains)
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
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard
            // An Azure host or an AWS region is a server too, although it is typed without a scheme.
            let components = URLComponents(string: text.contains("://") ? text : "https://\(text)"),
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
        guard usesApi, account != nil else { return }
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
