/// Read-only checks the monitor may run while the panel is closed.
@MainActor
protocol BridgeMonitoring: AnyObject {
    /// Models currently shown in the Codex picker.
    var addedModels: Set<DiscoveredModel.ID> { get }

    /// Receives the bridge's health when a user action reveals it between checks.
    var healthObserver: ((BridgeHealth) -> Void)? { get set }

    /// Runs when a user action starts to change the service, before its outcome is known.
    var serviceChangeObserver: (() -> Void)? { get set }

    /// Checks the bridge without changing it or reporting routine failures or calling `healthObserver`.
    func checkHealth() async -> BridgeHealth

    /// Reads the catalogs of ready providers, which is empty when none answers.
    ///
    /// Returns nil without launching a provider CLI when discovery does not apply right now.
    func readCatalogs() async -> [ModelCatalog]?
}
