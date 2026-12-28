import SwiftUI

/// Gathers what needs the user's attention: an outage, a newer version and new models.
struct PanelNotices: View {
    /// Supplies the state of the service.
    @ObservedObject var bridge: BridgeController

    /// Supplies the newer version.
    @ObservedObject var updates: BridgeUpdates

    /// New models the user has not added.
    let newModels: [DiscoveredModel]

    /// Opens the new models in Settings.
    let reviewNewModels: () -> Void

    /// Hides the new models without adding them.
    let dismissNewModels: () -> Void

    /// Opens the release page of an update.
    @Environment(\.openURL) private var openURL

    var body: some View {
        if bridge.status.kind == .notResponding { outageNotice }
        updateNotice
        if !newModels.isEmpty {
            NewModelsNotice(
                bridge: bridge,
                models: newModels,
                review: reviewNewModels,
                dismiss: dismissNewModels
            )
        }
    }

    /// Explains an outage. The controls below offer the restart.
    private var outageNotice: some View {
        PanelNotice(
            symbol: "xmark.octagon.fill",
            tint: .red,
            title: "The bridge isn’t responding",
            message: "Codex can’t use bridge models right now. Restart the bridge, or check the logs if it happens again."
        ) {
            Button("View Logs") { bridge.openLog() }
                .buttonStyle(PanelButtonStyle())
        }
    }

    /// Presents a newer version with the action that applies to it.
    @ViewBuilder private var updateNotice: some View {
        switch updates.offer {
        case .installable(let version):
            PanelNotice(
                symbol: "arrow.down.circle.fill",
                tint: .accentColor,
                title: "Version \(version) is available",
                message: bridge.installation == .bundled ? updateConsequence : nil
            ) {
                Button("Install and Relaunch") { updates.install(over: bridge) }
                    .buttonStyle(PanelButtonStyle(prominence: .primary))
                    .disabled(!updates.canInstall(over: bridge))
            }
        case .releaseOnly(let version, let page):
            PanelNotice(
                symbol: "arrow.down.circle.fill",
                tint: .accentColor,
                title: "Version \(version) is available",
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
}
