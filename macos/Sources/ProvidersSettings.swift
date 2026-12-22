import SwiftUI

/// The accounts the bridge uses, grouped by how it reaches them, or the details of one.
struct ProvidersSettings: View {
    /// Supplies the connections and their models.
    @ObservedObject private var bridge: BridgeController

    /// Holds the open account and the steps that add one.
    @ObservedObject private var navigation: SettingsNavigation

    /// The services behind the observed objects.
    private let services: AppServices

    /// Observes the services it presents.
    init(services: AppServices) {
        self.services = services
        bridge = services.bridge
        navigation = services.navigation
    }

    var body: some View {
        content
            .sheet(isPresented: $navigation.isAddingProvider) { AddProviderSheet(services: services) }
            // The account can also be removed in Terminal. A failed read proves nothing.
            .onChange(of: bridge.connections) { connections in
                if bridge.snapshot != nil, !connections.contains(where: { $0.id == navigation.connection }) {
                    navigation.connection = nil
                }
            }
    }

    /// The open account, or the list.
    @ViewBuilder private var content: some View {
        if let connection = bridge.connections.first(where: { $0.id == navigation.connection }) {
            ConnectionSettings(
                connection: connection,
                services: services
            )
            .id(connection.id)
        } else {
            list
        }
    }

    /// Every account.
    private var list: some View {
        Form {
            if bridge.connections.isEmpty {
                Section {
                    LabeledContent {
                        Button("Add Provider…") { navigation.isAddingProvider = true }
                            .disabled(bridge.installation != .bundled)
                    } label: {
                        SettingsRowLabel(
                            title: "No providers yet",
                            detail: bridge.installation == .bundled
                                ? "Connect Claude Code, Grok or Google Antigravity and choose the models you want in Codex."
                                : "Install the bridge in General before adding a provider."
                        )
                    }
                }
            } else {
                Section {
                    Label(
                        "Each account is separate. When the same model is available from several accounts, each one gets its own name in Codex.",
                        systemImage: "info.circle"
                    )
                    .foregroundStyle(.secondary)
                }
            }
            group(.cli, title: "Command-line tools", detail: "Uses your existing subscriptions")
            group(.api, title: "Direct API", detail: "Billed per token")
            group(.openRouter, title: "OpenRouter", detail: "Billed from OpenRouter credit")
        }
        .formStyle(.grouped)
    }

    /// The connections that use one method, or nothing when there are none.
    @ViewBuilder private func group(
        _ method: BridgeConnection.Method,
        title: String,
        detail: String
    ) -> some View {
        let connections = bridge.connections.filter { $0.knownMethod == method }
        if !connections.isEmpty {
            Section {
                ForEach(connections) { connection in
                    ProviderRow(
                        connection: connection,
                        bridge: bridge,
                        monitor: services.monitor,
                        signIn: services.signIn,
                        alerts: services.alerts
                    ) { navigation.connection = connection.id }
                }
            } header: {
                HStack {
                    Text(title)
                    Spacer()
                    Text(detail).font(.callout).fontWeight(.regular).foregroundStyle(.secondary)
                }
            }
        }
    }
}
