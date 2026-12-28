import Foundation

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

    /// Opens the sign-in of a provider's CLI.
    let signIn: AccountSignIn

    /// Reads usage and keeps the monthly budget.
    let usage: UsageMonitor

    /// Reads the bridge’s resources for the Advanced page and saves diagnostics reports.
    let diagnostics: DiagnosticsMonitor

    /// Announces API account problems and low credit.
    let alerts: ProviderAlerts

    /// Chooses what Settings shows.
    let navigation = SettingsNavigation()

    /// Connects the services to each other. Tests supply their own.
    init(
        bridge: BridgeController,
        updates: BridgeUpdates,
        notifications: BridgeNotifications,
        loginItem: LoginItem,
        folderAccess: FolderAccess,
        monitor: BridgeMonitor,
        signIn: AccountSignIn,
        usage: UsageMonitor,
        diagnostics: DiagnosticsMonitor,
        alerts: ProviderAlerts
    ) {
        self.bridge = bridge
        self.updates = updates
        self.notifications = notifications
        self.loginItem = loginItem
        self.folderAccess = folderAccess
        self.monitor = monitor
        self.signIn = signIn
        self.usage = usage
        self.diagnostics = diagnostics
        self.alerts = alerts
        monitor.provedKeyObserver = { [weak alerts] account in
            let date = Date()
            Task {
                await alerts?.keyVerified(
                    of: account,
                    at: date
                )
            }
        }
    }

    /// Creates the services that manage the current user's bridge.
    convenience init() {
        let bridge = BridgeController()
        let notifications = BridgeNotifications()
        let monitor = BridgeMonitor(
            bridge: bridge,
            notifier: notifications
        )
        self.init(
            bridge: bridge,
            updates: BridgeUpdates(notifier: notifications),
            notifications: notifications,
            loginItem: LoginItem(),
            folderAccess: FolderAccess(),
            monitor: monitor,
            signIn: AccountSignIn(
                bridge: bridge,
                monitor: monitor
            ),
            usage: UsageMonitor(
                read: { await bridge.readUsage() },
                notifier: notifications,
                pausePaidAccounts: { await bridge.pausePaidAccounts(when: $0) }
            ),
            diagnostics: DiagnosticsMonitor(
                read: { await bridge.readDiagnostics() },
                export: { await bridge.exportDiagnostics() }
            ),
            alerts: ProviderAlerts(
                readCredits: { await bridge.readCredits() },
                notifier: notifications,
                accountName: { [weak bridge] in bridge?.accountName($0) ?? $0 }
            )
        )
    }

    /// New models the user has not added since they were discovered.
    var newModels: [DiscoveredModel] {
        monitor.newModels.waiting(
            added: bridge.addedModels,
            disabledAccounts: bridge.disabledAccounts
        )
    }

    /// Everything the accounts that are turned on reported.
    var offeredModels: [DiscoveredModel] {
        let disabled = bridge.disabledAccounts
        return monitor.offeredModels.filter { !disabled.contains($0.id.account) }
    }

    /// The models of an account that Models lists besides the configured ones: none while the account is turned off.
    func offeredModels(of account: String) -> Set<String> {
        Set((offeredModels + newModels).filter { $0.id.account == account }.map(\.id.model))
    }

    /// Accounts in use whose CLI says that nobody is signed in.
    var signedOutAccounts: [BridgeConnection] {
        bridge.connections.filter { bridge.isEnabled($0) && monitor.accountStates[$0.id] == .signedOut }
    }

    /// Forgets the accounts a status no longer lists, such as ones removed in Terminal, with their models, balances,
    /// problems, notifications and the sign-ins the app is waiting for.
    ///
    /// The waits stop before anything suspends, so a sign-in started for the account afterwards keeps its own.
    /// - Parameter snapshot: The latest status. One that could not read the configuration changes nothing.
    func forgetAccounts(missingFrom snapshot: BridgeSnapshot) async {
        let forgotten = monitor.forgetAccounts(missingFrom: snapshot)
        for account in forgotten {
            signIn.stop(account)
            deselect(account)
        }
        let listed = snapshot.modelsError == nil ? snapshot.connections.map { Set($0.map(\.id)) } : nil
        await alerts.reconcile(
            listed: listed,
            forgetting: forgotten
        )
    }

    /// Clears only selections that still refer to the removed account after the command completes.
    private func deselect(_ account: String) {
        if navigation.connection == account { navigation.connection = nil }
        if navigation.modelFilter.account == account { navigation.modelFilter.account = nil }
    }

    /// Removes an account with everything the app remembers about it.
    ///
    /// - Returns: Whether it was removed.
    func remove(_ connection: BridgeConnection) async -> Bool {
        signIn.stop(connection.id)
        guard await bridge.removeAccount(connection.id) else { return false }
        monitor.forget(connection.id)
        deselect(connection.id)
        await alerts.forget(connection.id)
        return true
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
