import SwiftUI

/// The result of the last update check and the action that follows from it.
struct UpdateStatusRow: View {
    /// Checks for updates and installs them.
    @ObservedObject var updates: BridgeUpdates

    /// Tells whether the bridge is changing, which an installation would interrupt.
    @ObservedObject var bridge: BridgeController

    /// Opens the release page of an update.
    @Environment(\.openURL) private var openURL

    var body: some View {
        LabeledContent {
            HStack {
                if updates.busy { ProgressView().controlSize(.small) }
                switch updates.offer {
                case .installable:
                    Button("Install and Relaunch") { updates.install(over: bridge) }
                        .disabled(!updates.canInstall(over: bridge))
                case .releaseOnly(_, let page): Button("View Release") { openURL(page) }
                case nil: EmptyView()
                }
                Button("Check Now") { Task { await updates.check(.manual) } }.disabled(updates.busy)
            }
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(summary)
                // With an offer on screen, a status only explains a check or an installation that failed.
                if updates.offer != nil, let status = updates.status {
                    Text(status).font(.callout).foregroundStyle(.orange)
                }
            }
        }
    }

    /// The offered version, the last result, or the version in use.
    private var summary: String {
        switch updates.offer {
        case .installable(let version), .releaseOnly(let version, _): return "Version \(version) is available"
        case nil: return updates.status ?? "Codex Bridge \(updates.runningVersion)"
        }
    }
}
