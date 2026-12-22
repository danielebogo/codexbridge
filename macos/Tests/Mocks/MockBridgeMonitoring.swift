/// Returns stubbed checks and counts how often the monitor asked for them.
@MainActor
final class MockBridgeMonitoring: BridgeMonitoring {
    /// Models reported as already in the picker.
    var addedModels: Set<DiscoveredModel.ID> = []

    /// Whether the models in the picker are known.
    var isModelListCurrent = true

    /// Accounts the user turned off.
    var disabledAccounts: Set<String> = []

    /// Whether Codex is set up to use the bridge.
    var isCodexConnected: Bool? = true

    /// Passes the monitor what a user action revealed.
    var healthObserver: ((BridgeHealth) -> Void)?

    /// Tells the monitor that a user action is changing the service.
    var serviceChangeObserver: (() -> Void)?

    /// The result of every health check.
    var stubbedHealth: BridgeHealth = .responding

    /// The result of every discovery.
    var stubbedCatalogs: [ModelCatalog]? = []

    /// The accounts that do not answer in every discovery.
    var stubbedProblems: [AccountProblem] = []

    /// The account named by each discovery, or nil for all of them.
    private(set) var receivedAccounts: [String?] = []

    /// Discoveries requested so far.
    private(set) var catalogCallCount = 0

    /// Runs while a health check is in progress.
    var duringHealthCheck: () -> Void = {}

    /// Runs while a discovery is in progress.
    var duringDiscovery: () async -> Void = {}

    func accountName(_ account: String) -> String { BridgeProvider.names[account] ?? account }

    func checkHealth() async -> BridgeHealth {
        duringHealthCheck()
        return stubbedHealth
    }

    func readCatalogs(of account: String?) async -> ModelCatalog.Report? {
        catalogCallCount += 1
        receivedAccounts.append(account)
        await duringDiscovery()
        return stubbedCatalogs.map {
            ModelCatalog.Report(
                catalogs: $0,
                problems: stubbedProblems
            )
        }
    }
}
