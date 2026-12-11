/// Records the notifications the monitor asked for.
@MainActor
final class MockBridgeNotifying: BridgeNotifying {
    /// Outages announced, including those macOS refused.
    private(set) var outages = 0

    /// Whether notifications are accepted.
    var stubbedDelivery = true

    /// Runs while an outage notification is being delivered.
    var duringDelivery: () -> Void = {}

    /// Outages withdrawn.
    private(set) var recoveries = 0

    /// The models in each announcement.
    private(set) var announcedModels: [[String]] = []

    func notifyOutage(while isCurrent: () -> Bool) async -> Bool {
        guard isCurrent() else { return false }
        outages += 1
        duringDelivery()
        return stubbedDelivery
    }

    func clearOutage() { recoveries += 1 }

    func notifyNewModels(_ models: () -> [DiscoveredModel]) async -> Bool {
        announcedModels.append(models().map(\.id.model))
        return stubbedDelivery
    }
}
