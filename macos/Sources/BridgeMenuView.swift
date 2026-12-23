import SwiftUI

/// The menu bar panel: the state of the service, its controls and the way to Settings.
struct BridgeMenuView: View {
    /// Supplies the service state and runs its actions.
    @ObservedObject private var bridge: BridgeController

    /// Supplies the newer version.
    @ObservedObject private var updates: BridgeUpdates

    /// Supplies the new models.
    @ObservedObject private var monitor: BridgeMonitor

    /// Remembers a pending confirmation.
    @ObservedObject private var panel: BridgePanel

    /// The services behind the observed objects.
    private let services: AppServices

    /// Closes the panel and opens the Settings window.
    private let openSettings: () -> Void

    /// Observes the services it presents.
    init(
        services: AppServices,
        panel: BridgePanel,
        openSettings: @escaping () -> Void
    ) {
        self.services = services
        self.panel = panel
        self.openSettings = openSettings
        bridge = services.bridge
        updates = services.updates
        monitor = services.monitor
    }

    var body: some View {
        let newModels = services.newModels
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                PanelHeader(bridge: bridge)
                PanelNotices(
                    bridge: bridge,
                    updates: updates,
                    newModels: newModels,
                    reviewNewModels: {
                        services.navigation.showNewModels()
                        openSettings()
                    },
                    dismissNewModels: monitor.dismissNewModels
                )
                if bridge.needsFirstProvider {
                    PanelNotice(
                        symbol: "plus.circle",
                        tint: .accentColor,
                        title: "Add your first provider",
                        message: "Connect a command-line tool, use an API key or set up OpenRouter."
                    ) {
                        Button("Add Provider…") {
                            services.navigation.showProviders()
                            services.navigation.isAddingProvider = true
                            openSettings()
                        }
                        .buttonStyle(PanelButtonStyle(prominence: .primary))
                        .disabled(bridge.operation != nil)
                    }
                }
                ServiceTiles(
                    bridge: bridge,
                    newModels: newModels.count
                )
                ServiceControls(
                    bridge: bridge,
                    panel: panel
                )
                if let issue = bridge.issue {
                    message(issue).foregroundStyle(.orange)
                }
                if let status = updates.status {
                    message(status).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, PanelLayout.inset)
            .padding(.top, 15)
            .padding(.bottom, 14)
            Divider()
            PanelMenu(
                bridge: bridge,
                updates: updates,
                openSettings: openSettings
            )
        }
        .frame(width: PanelLayout.width)
    }

    /// The outcome of an action.
    private func message(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 2)
    }
}
