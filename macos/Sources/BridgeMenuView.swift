import SwiftUI

/// The menu bar panel.
struct BridgeMenuView: View {
    @ObservedObject var bridge: BridgeController
    @ObservedObject var updates: BridgeUpdates
    @ObservedObject var monitor: BridgeMonitor
    @ObservedObject var notifications: BridgeNotifications
    @ObservedObject var panel: BridgePanel

    /// Decides which provider's model list is open beside the panel.
    let disclosure: ProviderDisclosure

    var body: some View {
        let newModels = newModels
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                PanelHeader(bridge: bridge)
                PanelNotices(
                    bridge: bridge,
                    updates: updates,
                    notifications: notifications
                )
                SectionTabs(
                    section: $panel.section,
                    shownModels: shownModels,
                    newModels: newModels.count
                )
                switch panel.section {
                case .bridge:
                    ServiceSection(
                        bridge: bridge,
                        panel: panel
                    )
                case .models:
                    ModelsSection(
                        bridge: bridge,
                        disclosure: disclosure,
                        newModels: newModels,
                        dismissNewModels: monitor.dismissNewModels
                    )
                case .folderAccess:
                    FolderAccessSection()
                        .id(panel.opening)
                }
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
            PanelFooter(
                bridge: bridge,
                updates: updates
            )
        }
        .frame(width: PanelLayout.width)
    }

    /// New models the user has not added since they were discovered.
    private var newModels: [DiscoveredModel] {
        let added = bridge.addedModels
        return monitor.newModels.filter { !added.contains($0.id) }
    }

    /// How many configured models the picker shows, or nil when none is configured.
    private var shownModels: Int? {
        guard let models = bridge.snapshot?.models, !models.isEmpty else { return nil }
        return models.filter(bridge.isVisible).count
    }

    /// The outcome of an action.
    private func message(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 2)
    }
}
