import SwiftUI

/// Saved folder permissions and where each connection sends prompts.
struct PrivacySettings: View {
    /// Supplies the connections.
    @ObservedObject private var bridge: BridgeController

    /// Lists and revokes the permissions.
    @ObservedObject private var folderAccess: FolderAccess

    /// Whether Revoke All is waiting for confirmation.
    @State private var isConfirmingRevocation = false

    /// Observes the services it presents.
    init(services: AppServices) {
        bridge = services.bridge
        folderAccess = services.folderAccess
    }

    var body: some View {
        Form {
            folders
            if !bridge.connections.isEmpty {
                Section("Where your prompts go") {
                    ForEach(bridge.connections) { destination($0) }
                }
            }
        }
        .formStyle(.grouped)
        .task { await folderAccess.refresh() }
        .alert("Revoke all folder permissions?", isPresented: $isConfirmingRevocation) {
            Button("Revoke All", role: .destructive) {
                Task { await folderAccess.revoke(folderAccess.grants) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The bridge asks again the next time a model needs one of these folders.")
        }
    }

    /// The permissions, or why there are none.
    private var folders: some View {
        Section {
            if let issue = folderAccess.issue {
                LabeledContent {
                    Button("Retry") { Task { await folderAccess.refresh() } }
                } label: {
                    Text(issue).foregroundStyle(.orange)
                }
            }
            ForEach(folderAccess.grants) { row($0) }
            if folderAccess.grants.isEmpty && folderAccess.issue == nil {
                Text(folderAccess.isBusy ? "Loading permissions…" : "No saved folder permissions. One-time approvals expire automatically.")
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Folder access")
        } footer: {
            HStack(alignment: .firstTextBaseline) {
                Text("Codex still enforces its own sandbox. A permission only stops the bridge from asking again for that folder.")
                    .foregroundStyle(.secondary)
                Spacer()
                if folderAccess.grants.count > 1 {
                    Button("Revoke All…", role: .destructive) { isConfirmingRevocation = true }
                }
            }
        }
        .disabled(folderAccess.isBusy)
    }

    /// A permission. The complete path and chat identifier are in its help and accessibility label.
    private func row(_ grant: FolderGrant) -> some View {
        let account = accountName(grant)
        let detail = "\(account) · \(grant.threadId ?? "Always")"
        return HStack(spacing: 10) {
            Image(systemName: "folder").foregroundStyle(.secondary).accessibilityHidden(true)
            HStack(spacing: 10) {
                Text(verbatim: (grant.folder as NSString).abbreviatingWithTildeInPath)
                    .font(.system(.body, design: .monospaced))
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 6) {
                    ProviderLogo(
                        provider: grant.provider,
                        size: 18
                    )
                    Text(account)
                }
                .frame(width: 170, alignment: .leading)
                Text(grant.threadId.map { "Chat \($0.prefix(8))" } ?? "Always")
                    .foregroundStyle(.secondary)
                    .frame(width: 100, alignment: .leading)
            }
            .lineLimit(1)
            .help("\(grant.folder)\n\(detail)")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(grant.folder), \(detail)")
            Button("Revoke") { Task { await folderAccess.revoke([grant]) } }
                .accessibilityLabel("Revoke access to \(grant.folder) for \(detail)")
        }
    }

    /// The account a permission is limited to.
    private func accountName(_ grant: FolderGrant) -> String {
        let id = grant.connection ?? grant.provider
        return bridge.connections.first { $0.id == id }?.name
            ?? BridgeProvider.names[id]
            ?? id
    }

    /// The company that receives a connection's prompts.
    private func destination(_ connection: BridgeConnection) -> some View {
        LabeledContent {
            Text(recipient(connection))
        } label: {
            HStack(spacing: 9) {
                ProviderLogo(
                    provider: connection.provider,
                    size: 20
                )
                Text(connection.name)
            }
        }
    }

    /// Who receives the prompts and whose terms apply.
    private func recipient(_ connection: BridgeConnection) -> String {
        switch connection.provider {
        case "claude": return "Anthropic · through your Claude account"
        case "grok": return "xAI · through your Grok account"
        case "antigravity": return "Google · through your Google account"
        case "copilot": return "GitHub, then the model’s own provider"
        case "openrouter": return "OpenRouter, then the model’s own provider"
        case "nim": return "NVIDIA · its trial API may record prompts"
        case _ where connection.method == BridgeConnection.Method.cli.rawValue:
            return "\(connection.company ?? connection.name), then the model’s own provider"
        default: return connection.company.map { "\($0) · through its API" } ?? "The endpoint you configured"
        }
    }
}
