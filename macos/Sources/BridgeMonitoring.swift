/// Read-only checks the monitor may run while the panel is closed.
@MainActor
protocol BridgeMonitoring: AnyObject {
    /// Models currently shown in the Codex picker.
    var addedModels: Set<DiscoveredModel.ID> { get }

    /// Checks the bridge without changing it or reporting routine failures.
    func checkHealth() async -> BridgeHealth

    /// Reads the catalogs of ready providers, which is empty when none answers.
    ///
    /// Returns nil without launching a provider CLI when discovery does not apply right now.
    func readCatalogs() async -> [ModelCatalog]?
}
