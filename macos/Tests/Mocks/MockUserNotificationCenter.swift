import UserNotifications

/// Accepts every notification and lets a test act at each point where delivery suspends.
@MainActor
final class MockUserNotificationCenter: UserNotificationCenter {
    /// Unused, because tests do not click notifications.
    weak var delegate: UNUserNotificationCenterDelegate?

    /// Runs while the permission is being read, before anything is submitted.
    var duringPermissionCheck: () async -> Void = {}

    /// Runs after a notification is submitted, before macOS accepts it.
    var duringSubmission: () async -> Void = {}

    /// Why macOS does not accept a submitted notification, or nil when it does.
    var submissionError: Error?

    /// Identifiers handed to macOS.
    private(set) var submitted: [String] = []

    /// The text of each notification handed to macOS.
    private(set) var bodies: [String] = []

    /// Identifiers withdrawn after macOS could have shown them.
    private(set) var withdrawn: [String] = []

    func authorizationStatus() async -> UNAuthorizationStatus {
        await Task.yield()
        await duringPermissionCheck()
        return .authorized
    }

    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool { true }

    func submit(_ request: UNNotificationRequest) async throws {
        submitted.append(request.identifier)
        bodies.append(request.content.body)
        await Task.yield()
        await duringSubmission()
        if let submissionError { throw submissionError }
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {}

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {
        withdrawn += identifiers
    }
}
