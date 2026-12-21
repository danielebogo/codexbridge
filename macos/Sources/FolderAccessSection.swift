import SwiftUI

/// Displays permissions saved by the bridge without opening the folders themselves.
struct FolderAccessSection: View {
    /// Serializes reads with a revocation while the panel stays open.
    @State private var store = FolderGrantStore()

    /// A fresh snapshot is loaded when the tab or popover opens.
    @State private var grants: [FolderGrant] = []

    /// Prevents a second action from racing the current refresh.
    @State private var busy = false

    /// An actionable error for the most recent refresh or revocation.
    @State private var issue: String?

    /// Keeps rows aligned even for long folder paths and thread identifiers.
    private let rowHeight: CGFloat = 56

    /// Keeps the footer visible regardless of how many folders have been approved.
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Saved permissions")
                    .font(.callout.weight(.medium))
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    Task { await refresh() }
                } label: {
                    Label("Refresh permissions", systemImage: "arrow.clockwise")
                        .labelStyle(.iconOnly)
                }
                .buttonStyle(.borderless)
                .help("Refresh permissions")
            }
            .padding(.horizontal, 2)
            if let issue {
                Text(issue)
                    .font(.callout)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !grants.isEmpty {
                PanelCard {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(grants) { grant in
                                row(grant)
                                    .frame(height: rowHeight)
                                    .overlay(alignment: .bottom) {
                                        if grant.id != grants.last?.id {
                                            Divider().padding(.leading, PanelLayout.rowInset)
                                        }
                                    }
                            }
                        }
                    }
                    .frame(height: CGFloat(min(grants.count, 4)) * rowHeight)
                }
            } else if issue == nil {
                Text(busy ? "Loading permissions…" : "No saved folder permissions. One-time approvals expire automatically.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 2)
            }
        }
        .disabled(busy)
        .task { await refresh() }
    }

    /// Shows the complete path and chat identifier in help and accessibility labels.
    private func row(_ grant: FolderGrant) -> some View {
        let name = BridgeProvider.names[grant.provider] ?? grant.provider
        let provider = grant.connection.map { "\(name) (\($0))" } ?? name
        let scope = grant.threadId.map { "Chat · \($0.prefix(8))" } ?? "Always"
        let detail = "\(provider) · \(grant.threadId ?? "Always")"
        return HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: grant.folder).truncationMode(.middle)
                Text("\(provider) · \(scope)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .help("\(grant.folder)\n\(detail)")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(grant.folder), \(detail)")
            Spacer(minLength: 0)
            Button("Revoke", role: .destructive) {
                Task { await refresh(revoking: grant) }
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Revoke access to \(grant.folder) for \(detail)")
        }
        .padding(.horizontal, PanelLayout.rowInset)
    }

    /// Reloads the list after each action, including a stale or replaced permission.
    @MainActor
    private func refresh(revoking grant: FolderGrant? = nil) async {
        if busy { return }
        busy = true
        defer { busy = false }
        issue = nil
        if let grant {
            do {
                try await store.revoke(grant)
            } catch {
                issue = "Couldn’t revoke access. Refresh and try again."
            }
        }
        do {
            grants = try await store.grants()
        } catch {
            grants = []
            issue = "Couldn’t load permissions. Check the bridge folder and refresh."
        }
    }
}
