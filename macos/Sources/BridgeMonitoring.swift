/// Read-only checks the monitor may run while the panel is closed.
@MainActor
protocol BridgeMonitoring: AnyObject {
    /// Models currently shown in the Codex picker.
    var addedModels: Set<DiscoveredModel.ID> { get }

    /// Whether `addedModels` can be relied on. It cannot during a panel operation, which may have changed the
    /// picker already, or after the list could not be read.
    var isModelListCurrent: Bool { get }

    /// Whether Codex is set up to use the bridge, as read by the last status, or nil when that is not known.
    var isCodexConnected: Bool? { get }

    /// Accounts the user turned off, whose new models are neither announced nor counted.
    var disabledAccounts: Set<String> { get }

    /// The name the user knows an account by.
    func accountName(_ account: String) -> String

    /// Receives the bridge's health when a user action reveals it between checks.
    var healthObserver: ((BridgeHealth) -> Void)? { get set }

    /// Runs when a user action starts to change the service, before its outcome is known.
    var serviceChangeObserver: (() -> Void)? { get set }

    /// Checks the bridge without changing it or reporting routine failures or calling `healthObserver`.
    func checkHealth() async -> BridgeHealth

    /// Reads the catalogs of ready accounts and why the others did not answer.
    ///
    /// Returns nil without launching a provider CLI when discovery does not apply right now.
    /// - Parameter account: The only account to ask, or nil for every account that is turned on.
    func readCatalogs(of account: String?) async -> ModelCatalog.Report?
}
