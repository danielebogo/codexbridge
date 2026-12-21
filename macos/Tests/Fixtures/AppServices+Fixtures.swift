import Foundation

extension AppServices {
    /// Services that never reach the real bridge, Login Items, preferences or folder permissions.
    ///
    /// - Parameter bridge: A controller confined to a fixture.
    /// - Parameter monitored: Supplies the monitor's checks and catalogs.
    static func isolated(
        bridge: BridgeController,
        monitored: BridgeMonitoring? = nil,
        updates: BridgeUpdates? = nil
    ) -> AppServices {
        let defaults = MockUserDefaults()
        // The store refuses folders behind a symbolic link, which the user's temporary directory is.
        let unused = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)
        return AppServices(
            bridge: bridge,
            updates: updates ?? BridgeUpdates(defaults: defaults),
            notifications: BridgeNotifications(
                center: MockUserNotificationCenter(),
                defaults: defaults
            ),
            loginItem: LoginItem(service: MockLoginItemService()),
            folderAccess: FolderAccess(store: FolderGrantStore(directory: unused)),
            monitor: BridgeMonitor(
                bridge: monitored ?? bridge,
                notifier: MockBridgeNotifying(),
                defaults: defaults
            )
        )
    }
}
