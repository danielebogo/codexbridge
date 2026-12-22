import AppKit
import UserNotifications

/// Asks for notification permission, delivers local notifications and opens what they refer to.
@MainActor
final class BridgeNotifications: NSObject, ObservableObject, BridgeNotifying, UNUserNotificationCenterDelegate {
    /// Where a notification stores what to open.
    private nonisolated static let destinationKey = "section"

    /// The user's current choice, or nil until macOS reports it.
    @Published private(set) var permission: UNAuthorizationStatus?

    /// Events the user turned off. Every other one is announced.
    @Published private var mutedEvents: Set<NotificationEvent>

    /// Opens what a clicked notification is about.
    var open: ((BridgeDestination) -> Void)?

    /// The app's notification center.
    private let center: UserNotificationCenter

    /// Stores the user's choices.
    private let defaults: UserDefaults

    /// Uses the app's own notification center, which needs an app bundle, unless tests replace it.
    init(
        center: UserNotificationCenter = UNUserNotificationCenter.current(),
        defaults: UserDefaults = .standard
    ) {
        self.center = center
        self.defaults = defaults
        mutedEvents = Set(NotificationEvent.allCases.filter { defaults.object(forKey: $0.rawValue) as? Bool == false })
    }

    /// Whether an event is announced. The app shows it in its own windows either way.
    subscript(event: NotificationEvent) -> Bool {
        get { !mutedEvents.contains(event) }
        set {
            if newValue { mutedEvents.remove(event) } else { mutedEvents.insert(event) }
            defaults.set(newValue, forKey: event.rawValue)
        }
    }

    /// Receives clicks, including the one that launched the app. Call before launch finishes.
    func start() {
        center.delegate = self
        Task { await refreshPermission() }
    }

    /// Reads a choice the user may have changed in System Settings.
    func refreshPermission() async {
        permission = await center.authorizationStatus()
    }

    /// Shows the macOS permission request after the user asks for notifications in Settings.
    func requestPermission() async {
        do {
            _ = try await center.requestAuthorization(options: [.alert, .sound])
        } catch {
            NSLog("Could not request notification permission: %@", error.localizedDescription)
        }
        await refreshPermission()
    }

    /// Opens the app's notification settings, where a denied choice can be changed.
    func openSettings() {
        let bundle = Bundle.main.bundleIdentifier ?? ""
        if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(bundle)") {
            NSWorkspace.shared.open(url)
        }
    }

    /// Posts the notice an event describes once macOS allows it, unless the user turned the event off.
    ///
    /// - Parameter notice: Builds the notice when it is delivered, or returns nil when there is nothing to tell any more.
    /// - Returns: Whether macOS accepted a notification.
    func notify(
        _ event: NotificationEvent,
        _ notice: () -> BridgeNotice?
    ) async -> Bool {
        guard self[event] else { return false }
        return await deliver {
            guard self[event], let notice = notice() else { return nil }
            return request(
                event.identifier,
                notice: notice
            )
        }
    }

    /// Removes the event's notification, whether it is still pending or already shown.
    func withdraw(_ event: NotificationEvent) {
        center.removePendingNotificationRequests(withIdentifiers: [event.identifier])
        center.removeDeliveredNotifications(withIdentifiers: [event.identifier])
    }

    /// Describes a notification and what it opens.
    private func request(
        _ identifier: String,
        notice: BridgeNotice
    ) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.userInfo = [Self.destinationKey: notice.destination.rawValue]
        return UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    }

    /// Posts immediately and returns whether macOS accepted the notification.
    ///
    /// - Parameter makeRequest: Describes the notification, or returns nil when it no longer applies. Runs after
    ///   the last suspension, because a posted banner and its sound cannot be taken back.
    private func deliver(_ makeRequest: () -> UNNotificationRequest?) async -> Bool {
        await refreshPermission()
        guard permission == .authorized || permission == .provisional else { return false }
        guard let request = makeRequest() else { return false }
        do {
            try await center.submit(request)
            return true
        } catch {
            NSLog("Could not deliver a Codex Bridge notification: %@", error.localizedDescription)
            return false
        }
    }

    /// Shows banners even when the menu bar app counts as frontmost.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    /// Opens the destination named by the clicked notification.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard
            response.actionIdentifier == UNNotificationDefaultActionIdentifier,
            let name = response.notification.request.content.userInfo[Self.destinationKey] as? String,
            let destination = BridgeDestination(rawValue: name)
        else {
            return
        }
        await MainActor.run { open?(destination) }
    }
}
