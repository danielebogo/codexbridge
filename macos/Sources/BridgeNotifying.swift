/// Delivers the monitor's findings outside the panel.
@MainActor
protocol BridgeNotifying: AnyObject {
    /// Announces that the bridge stopped answering.
    ///
    /// - Returns: Whether macOS accepted the notification. It does not when the user has not allowed them.
    func notifyOutage() async -> Bool

    /// Withdraws the outage notification once it no longer applies.
    func clearOutage()

    /// Announces models that appeared in a provider catalog.
    func notifyNewModels(_ models: [DiscoveredModel])
}
