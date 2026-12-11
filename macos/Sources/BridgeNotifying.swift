/// Delivers the monitor's findings outside the panel.
@MainActor
protocol BridgeNotifying: AnyObject {
    /// Announces that the bridge stopped answering.
    ///
    /// - Parameter isCurrent: Whether the outage still applies, asked once nothing else can delay the notification.
    /// - Returns: Whether macOS accepted the notification. It does not when the user has not allowed them or
    ///   the outage no longer applies.
    func notifyOutage(while isCurrent: () -> Bool) async -> Bool

    /// Withdraws the outage notification once it no longer applies.
    func clearOutage()

    /// Announces models that appeared in a provider catalog.
    func notifyNewModels(_ models: [DiscoveredModel])
}
