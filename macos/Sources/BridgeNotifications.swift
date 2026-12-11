import AppKit
import UserNotifications

/// Asks for notification permission, delivers local notifications and opens the panel they refer to.
@MainActor
final class BridgeNotifications: NSObject, ObservableObject, BridgeNotifying, UNUserNotificationCenterDelegate {
    /// Identifiers let a newer notification replace an older one about the same subject.
    private enum Identifier {
        /// The bridge stopped answering.
        static let outage = "bridge-outage"

        /// Provider catalogs gained models.
        static let models = "new-models"
    }

    /// Where a notification stores the section to open.
    private nonisolated static let sectionKey = "section"

    /// The user's current choice, or nil until macOS reports it.
    @Published private(set) var permission: UNAuthorizationStatus?

    /// Opens the panel at a section when the user clicks a notification.
    var open: ((BridgeSection) -> Void)?

    /// The app's notification center.
    private let center: UserNotificationCenter

    /// Uses the app's own notification center, which needs an app bundle, unless tests replace it.
    init(center: UserNotificationCenter = UNUserNotificationCenter.current()) {
        self.center = center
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

    /// Shows the macOS permission request after the user asks for notifications in the panel.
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

    func notifyOutage(while isCurrent: () -> Bool) async -> Bool {
        await deliver {
            guard isCurrent() else { return nil }
            return request(
                Identifier.outage,
                title: "Codex Bridge isn’t responding",
                body: "Open Codex Bridge to check its status and log.",
                section: .bridge
            )
        }
    }

    func clearOutage() {
        center.removePendingNotificationRequests(withIdentifiers: [Identifier.outage])
        center.removeDeliveredNotifications(withIdentifiers: [Identifier.outage])
    }

    func notifyNewModels(_ models: () -> [DiscoveredModel]) async -> Bool {
        await deliver {
            let models = models()
            if models.isEmpty { return nil }
            return request(
                Identifier.models,
                title: models.count == 1 ? "New model available" : "New models available",
                body: "\(models.map(\.name).formatted(.list(type: .and))). Choose Add Models to use \(models.count == 1 ? "it" : "them") in Codex.",
                section: .models
            )
        }
    }

    /// Describes a notification that opens a section of the panel.
    private func request(
        _ identifier: String,
        title: String,
        body: String,
        section: BridgeSection
    ) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = [Self.sectionKey: section.rawValue]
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

    /// Opens the section named by the clicked notification.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard
            response.actionIdentifier == UNNotificationDefaultActionIdentifier,
            let name = response.notification.request.content.userInfo[Self.sectionKey] as? String,
            let section = BridgeSection(rawValue: name)
        else {
            return
        }
        await MainActor.run { open?(section) }
    }
}
