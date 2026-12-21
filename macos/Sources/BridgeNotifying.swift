/// Delivers the app's findings outside its windows.
@MainActor
protocol BridgeNotifying: AnyObject {
    /// Announces an event.
    ///
    /// - Parameter notice: What to say, or nil when the event no longer applies. Asked once nothing else can delay
    ///   the notification. Answering submits it at once, so the caller owns a submission until this method returns.
    /// - Returns: Whether macOS accepted the notification. It does not when the user has not allowed them, turned
    ///   the event off, or the event no longer applies.
    func notify(
        _ event: NotificationEvent,
        _ notice: () -> BridgeNotice?
    ) async -> Bool

    /// Withdraws the notification of an event that no longer applies.
    func withdraw(_ event: NotificationEvent)
}
