import AppKit
import UserNotifications

/// Asks for notification permission, delivers local notifications and opens what they refer to.
@MainActor
final class BridgeNotifications: NSObject, ObservableObject, BridgeNotifying, UNUserNotificationCenterDelegate {
    /// Identifiers let a newer notification replace an older one about the same subject.
    private enum Identifier {
        /// The bridge stopped answering.
        static let outage = "bridge-outage"

        /// Provider catalogs gained models.
        static let models = "new-models"
    }

    /// Where a notification stores what to open.
    private nonisolated static let destinationKey = "section"

    /// Where the choice to hear about new models is stored.
    private static let newModelsKey = "notifiesNewModels"

    /// Where the choice to hear about outages is stored.
    private static let outagesKey = "notifiesOutages"

    /// The user's current choice, or nil until macOS reports it.
    @Published private(set) var permission: UNAuthorizationStatus?

    /// Whether to announce new models. They stay marked in the app either way.
    @Published var notifiesNewModels: Bool {
        didSet { defaults.set(notifiesNewModels, forKey: Self.newModelsKey) }
    }

    /// Whether to announce that the bridge stopped responding.
    @Published var notifiesOutages: Bool {
        didSet { defaults.set(notifiesOutages, forKey: Self.outagesKey) }
    }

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
        notifiesNewModels = defaults.object(forKey: Self.newModelsKey) as? Bool ?? true
        notifiesOutages = defaults.object(forKey: Self.outagesKey) as? Bool ?? true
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

    func notifyOutage(while isCurrent: () -> Bool) async -> Bool {
        guard notifiesOutages else { return false }
        return await deliver {
            guard notifiesOutages, isCurrent() else { return nil }
            return request(
                Identifier.outage,
                title: "Codex Bridge isn’t responding",
                body: "Open Codex Bridge to check its status and log.",
                destination: .panel
            )
        }
    }

    func clearOutage() {
        center.removePendingNotificationRequests(withIdentifiers: [Identifier.outage])
        center.removeDeliveredNotifications(withIdentifiers: [Identifier.outage])
    }

    func notifyNewModels(_ models: () -> [DiscoveredModel]) async -> Bool {
        guard notifiesNewModels else { return false }
        return await deliver {
            guard notifiesNewModels else { return nil }
            let models = models()
            if models.isEmpty { return nil }
            return request(
                Identifier.models,
                title: models.count == 1 ? "New model available" : "New models available",
                body: "\(models.map(\.name).formatted(.list(type: .and))). Open Settings to add \(models.count == 1 ? "it" : "them") to Codex.",
                destination: .newModels
            )
        }
    }

    /// Describes a notification and what it opens.
    private func request(
        _ identifier: String,
        title: String,
        body: String,
        destination: BridgeDestination
    ) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = [Self.destinationKey: destination.rawValue]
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
