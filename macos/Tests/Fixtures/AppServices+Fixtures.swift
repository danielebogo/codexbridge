import Foundation

extension AppServices {
    /// Services that never reach the real bridge, Login Items, preferences or folder permissions.
    ///
    /// - Parameter bridge: A controller confined to a fixture.
    /// - Parameter monitored: Supplies the monitor's checks and catalogs.
    /// - Parameter openTerminal: Receives each sign-in script instead of Terminal.
    static func isolated(
        bridge: BridgeController,
        monitored: BridgeMonitoring? = nil,
        updates: BridgeUpdates? = nil,
        openTerminal: @escaping (URL) -> Bool = { _ in false }
    ) -> AppServices {
        let defaults = MockUserDefaults()
        // The store refuses folders behind a symbolic link, which the user's temporary directory is.
        let unused = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)
        let monitor = BridgeMonitor(
            bridge: monitored ?? bridge,
            notifier: MockBridgeNotifying(),
            defaults: defaults
        )
        return AppServices(
            bridge: bridge,
            updates: updates ?? BridgeUpdates(defaults: defaults),
            notifications: BridgeNotifications(
                center: MockUserNotificationCenter(),
                defaults: defaults
            ),
            loginItem: LoginItem(service: MockLoginItemService()),
            folderAccess: FolderAccess(store: FolderGrantStore(directory: unused)),
            monitor: monitor,
            signIn: AccountSignIn(
                bridge: bridge,
                monitor: monitor,
                interval: 0.01,
                defaults: defaults,
                open: openTerminal
            ),
            usage: UsageMonitor(
                read: { await bridge.readUsage() },
                notifier: MockBridgeNotifying(),
                defaults: defaults,
                pausePaidAccounts: { _ in true }
            ),
            diagnostics: DiagnosticsMonitor(
                read: { await bridge.readDiagnostics() },
                export: { await bridge.exportDiagnostics() }
            ),
            alerts: ProviderAlerts(
                readCredits: { await bridge.readCredits() },
                notifier: MockBridgeNotifying(),
                defaults: defaults,
                accountName: { $0 }
            )
        )
    }
}
