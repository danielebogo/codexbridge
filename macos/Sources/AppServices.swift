/// The state shared by the menu bar panel and the Settings window.
@MainActor
final class AppServices {
    /// Reads and changes the bridge service.
    let bridge: BridgeController

    /// Finds and installs new versions of the app.
    let updates: BridgeUpdates

    /// Watches the bridge and the provider catalogs.
    let monitor: BridgeMonitor

    /// Delivers macOS notifications.
    let notifications: BridgeNotifications

    /// Opens the app at login.
    let loginItem: LoginItem

    /// Lists and revokes folder permissions.
    let folderAccess: FolderAccess

    /// Chooses what Settings shows.
    let navigation = SettingsNavigation()

    /// Connects the services to each other. Tests supply their own.
    init(
        bridge: BridgeController,
        updates: BridgeUpdates,
        notifications: BridgeNotifications,
        loginItem: LoginItem,
        folderAccess: FolderAccess,
        monitor: BridgeMonitor
    ) {
        self.bridge = bridge
        self.updates = updates
        self.notifications = notifications
        self.loginItem = loginItem
        self.folderAccess = folderAccess
        self.monitor = monitor
    }

    /// Creates the services that manage the current user's bridge.
    convenience init() {
        let bridge = BridgeController()
        let notifications = BridgeNotifications()
        self.init(
            bridge: bridge,
            updates: BridgeUpdates(),
            notifications: notifications,
            loginItem: LoginItem(),
            folderAccess: FolderAccess(),
            monitor: BridgeMonitor(
                bridge: bridge,
                notifier: notifications
            )
        )
    }

    /// New models the user has not added since they were discovered.
    var newModels: [DiscoveredModel] {
        let added = bridge.addedModels
        return monitor.newModels.filter { !added.contains($0.id) }
    }

    /// Reads everything that can change outside the app while Settings is closed or in the background.
    func refresh() async {
        loginItem.refresh()
        async let permission: Void = notifications.refreshPermission()
        async let grants: Void = folderAccess.refresh()
        async let status: Void = bridge.refresh()
        _ = await (permission, grants, status)
    }
}
