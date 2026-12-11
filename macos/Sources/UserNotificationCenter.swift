import UserNotifications

/// The parts of the macOS notification center the app uses.
@MainActor
protocol UserNotificationCenter: AnyObject {
    /// Receives clicks on notifications.
    var delegate: UNUserNotificationCenterDelegate? { get set }

    /// Reads whether the user allows notifications.
    func authorizationStatus() async -> UNAuthorizationStatus

    /// Shows the macOS permission request, or returns the choice the user already made.
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool

    /// Hands a notification to macOS before the first suspension, so the caller's last check still holds.
    ///
    /// - Throws: The reason macOS did not accept it.
    func submit(_ request: UNNotificationRequest) async throws

    /// Cancels notifications that macOS has not shown yet.
    func removePendingNotificationRequests(withIdentifiers identifiers: [String])

    /// Withdraws notifications that macOS has shown.
    func removeDeliveredNotifications(withIdentifiers identifiers: [String])
}

/// Connects the app to the real notification center.
extension UNUserNotificationCenter: UserNotificationCenter {
    /// Reads only the choice, because the full settings are not needed outside this call.
    func authorizationStatus() async -> UNAuthorizationStatus {
        await notificationSettings().authorizationStatus
    }

    /// Uses the callback version of `add`, because the imported async version may leave the main actor
    /// before it reaches macOS.
    func submit(_ request: UNNotificationRequest) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            add(request) { @Sendable error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume()
                }
            }
        }
    }
}
