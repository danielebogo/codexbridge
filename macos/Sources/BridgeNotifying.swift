/// Delivers the monitor's findings outside the panel.
@MainActor
protocol BridgeNotifying: AnyObject {
    /// Announces that the bridge stopped answering.
    ///
    /// - Parameter isCurrent: Whether the outage still applies, asked once nothing else can delay the notification.
    ///   Answering true submits it at once, so the caller owns a submission until this method returns.
    /// - Returns: Whether macOS accepted the notification. It does not when the user has not allowed them or
    ///   the outage no longer applies.
    func notifyOutage(while isCurrent: () -> Bool) async -> Bool

    /// Withdraws the outage notification once it no longer applies.
    func clearOutage()

    /// Announces models that appeared in a provider catalog.
    ///
    /// - Parameter models: The models still worth announcing, asked once nothing else can delay the notification.
    /// - Returns: Whether macOS accepted the notification, which is not sent when there are no models left.
    func notifyNewModels(_ models: () -> [DiscoveredModel]) async -> Bool
}
