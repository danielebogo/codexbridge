/// Returns stubbed checks and counts how often the monitor asked for them.
@MainActor
final class MockBridgeMonitoring: BridgeMonitoring {
    /// Models reported as already in the picker.
    var addedModels: Set<DiscoveredModel.ID> = []

    /// Whether the models in the picker are known.
    var isModelListCurrent = true

    /// Passes the monitor what a user action revealed.
    var healthObserver: ((BridgeHealth) -> Void)?

    /// Tells the monitor that a user action is changing the service.
    var serviceChangeObserver: (() -> Void)?

    /// The result of every health check.
    var stubbedHealth: BridgeHealth = .responding

    /// The result of every discovery.
    var stubbedCatalogs: [ModelCatalog]? = []

    /// Discoveries requested so far.
    private(set) var catalogCallCount = 0

    /// Runs while a health check is in progress.
    var duringHealthCheck: () -> Void = {}

    /// Runs while a discovery is in progress.
    var duringDiscovery: () async -> Void = {}

    func checkHealth() async -> BridgeHealth {
        duringHealthCheck()
        return stubbedHealth
    }

    func readCatalogs() async -> [ModelCatalog]? {
        catalogCallCount += 1
        await duringDiscovery()
        return stubbedCatalogs
    }
}
