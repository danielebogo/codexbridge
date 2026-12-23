/// Records the notifications the app asked for.
@MainActor
final class MockBridgeNotifying: BridgeNotifying {
    /// Everything announced, including what macOS refused.
    private(set) var notices: [BridgeNotice] = []

    /// Events withdrawn.
    private(set) var withdrawn: [NotificationEvent] = []

    /// Whether notifications are accepted.
    var stubbedDelivery = true

    /// Runs while a notification is being delivered.
    var duringDelivery: () -> Void = {}

    /// Awaited while a notification is being delivered, so that a test can hold the delivery.
    var whileDelivering: () async -> Void = {}

    /// Outages announced.
    var outages: Int { notices.filter { $0 == .unresponsive || $0 == .stopped }.count }

    /// Outages withdrawn.
    var recoveries: Int { withdrawn.filter { $0 == .unresponsive || $0 == .stopped }.count }

    /// The models in each announcement.
    var announcedModels: [[String]] {
        notices.compactMap { if case .newModels(let models) = $0 { models.map(\.id.model) } else { nil } }
    }

    func notify(
        _ event: NotificationEvent,
        _ notice: () -> BridgeNotice?
    ) async -> Bool {
        guard let notice = notice() else { return false }
        notices.append(notice)
        duringDelivery()
        await whileDelivering()
        return stubbedDelivery
    }

    func withdraw(_ event: NotificationEvent) { withdrawn.append(event) }
}
