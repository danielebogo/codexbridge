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
    private let center = UNUserNotificationCenter.current()

    /// Receives clicks, including the one that launched the app. Call before launch finishes.
    func start() {
        center.delegate = self
        Task { await refreshPermission() }
    }

    /// Reads a choice the user may have changed in System Settings.
    func refreshPermission() async {
        permission = await center.notificationSettings().authorizationStatus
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

    func notifyOutage() async -> Bool {
        await deliver(
            Identifier.outage,
            title: "Codex Bridge isn’t responding",
            body: "Open Codex Bridge to check its status and log.",
            section: .bridge
        )
    }

    func clearOutage() {
        center.removePendingNotificationRequests(withIdentifiers: [Identifier.outage])
        center.removeDeliveredNotifications(withIdentifiers: [Identifier.outage])
    }

    func notifyNewModels(_ models: [DiscoveredModel]) {
        Task {
            _ = await deliver(
                Identifier.models,
                title: models.count == 1 ? "New model available" : "New models available",
                body: "\(models.map(\.name).formatted(.list(type: .and))). Choose Add Models to use \(models.count == 1 ? "it" : "them") in Codex.",
                section: .models
            )
        }
    }

    /// Posts immediately and returns whether macOS accepted the notification.
    private func deliver(
        _ identifier: String,
        title: String,
        body: String,
        section: BridgeSection
    ) async -> Bool {
        await refreshPermission()
        guard permission == .authorized || permission == .provisional else { return false }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = [Self.sectionKey: section.rawValue]
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        do {
            try await center.add(request)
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
