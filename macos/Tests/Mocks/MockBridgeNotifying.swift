/// Records the notifications the monitor asked for.
@MainActor
final class MockBridgeNotifying: BridgeNotifying {
    /// Outages announced.
    private(set) var outages = 0

    /// Outages withdrawn.
    private(set) var recoveries = 0

    /// The models in each announcement.
    private(set) var announcedModels: [[String]] = []

    func notifyOutage() { outages += 1 }

    func clearOutage() { recoveries += 1 }

    func notifyNewModels(_ models: [DiscoveredModel]) {
        announcedModels.append(models.map(\.id.model))
    }
}
