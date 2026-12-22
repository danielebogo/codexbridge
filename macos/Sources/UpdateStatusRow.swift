import SwiftUI

/// The result of the last update check and the action that follows from it.
struct UpdateStatusRow: View {
    /// Checks for updates and installs them.
    @ObservedObject var updates: BridgeUpdates

    /// Opens the release page of an update.
    @Environment(\.openURL) private var openURL

    var body: some View {
        LabeledContent {
            HStack {
                if updates.busy { ProgressView().controlSize(.small) }
                switch updates.offer {
                case .installable: Button("Install and Relaunch") { updates.install() }.disabled(updates.busy)
                case .releaseOnly(_, let page): Button("View Release") { openURL(page) }
                case nil: EmptyView()
                }
                Button("Check Now") { Task { await updates.check(.manual) } }.disabled(updates.busy)
            }
        } label: {
            Text(summary)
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
