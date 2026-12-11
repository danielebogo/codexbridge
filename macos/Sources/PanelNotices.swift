import SwiftUI
import UserNotifications

/// Gathers what needs the user's attention: a newer version and missing notification permission.
struct PanelNotices: View {
    /// Decides whether an update restarts the service.
    @ObservedObject var bridge: BridgeController

    /// Supplies the newer version.
    @ObservedObject var updates: BridgeUpdates

    /// Supplies the notification permission.
    @ObservedObject var notifications: BridgeNotifications

    @Environment(\.openURL) private var openURL

    var body: some View {
        if updates.offer != nil || needsPermission {
            PanelCard {
                updateNotice
                if updates.offer != nil && needsPermission {
                    Divider().padding(.leading, 42)
                }
                notificationNotice
            }
            .disabled(bridge.operation != nil)
        }
    }

    /// Presents a newer version with the action that applies to it.
    @ViewBuilder private var updateNotice: some View {
        switch updates.offer {
        case .installable(let version):
            PanelNotice(
                symbol: "arrow.down.circle.fill",
                tint: .accentColor,
                title: "Version \(version) available",
                message: bridge.installation == .bundled ? updateConsequence : nil
            ) {
                Button("Update") { updates.install() }
                    .buttonStyle(PanelButtonStyle(prominence: .primary))
                    .disabled(updates.busy)
            }
        case .releaseOnly(let version, let page):
            PanelNotice(
                symbol: "arrow.down.circle.fill",
                tint: .accentColor,
                title: "Version \(version) available",
                message: "This version must be downloaded from GitHub."
            ) {
                Button("View Release") { openURL(page) }
                    .buttonStyle(PanelButtonStyle())
            }
        case nil:
            EmptyView()
        }
    }

    /// What an update does to the service this app manages.
    private var updateConsequence: String {
        bridge.restartsAfterUpdate
            ? "Finish active Codex turns first. The bridge restarts after the update."
            : "The bridge stays stopped after the update."
    }

    /// Offers notifications, or explains how to allow them after a refusal.
    @ViewBuilder private var notificationNotice: some View {
        if needsPermission {
            PanelNotice(
                symbol: notifications.permission == .denied ? "bell.slash.fill" : "bell.fill",
                tint: .secondary,
                title: notifications.permission == .denied ? "Notifications are off" : "Notifications",
                message: notificationMessage
            ) {
                if notifications.permission == .denied {
                    Button("Open Settings") { notifications.openSettings() }
                        .buttonStyle(PanelButtonStyle())
                } else {
                    Button("Turn On") { Task { await notifications.requestPermission() } }
                        .buttonStyle(PanelButtonStyle())
                        .accessibilityLabel("Turn On Notifications")
                }
            }
        }
    }

    /// Whether the user has not allowed notifications. False until macOS reports the permission.
    private var needsPermission: Bool {
        notifications.permission == .notDetermined || notifications.permission == .denied
    }

    /// What notifications are for, until the user decides.
    private var notificationMessage: String? {
        notifications.permission == .notDetermined ? "Get notified about new models and bridge problems." : nil
    }
}
