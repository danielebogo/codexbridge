import SwiftUI

/// The accounts the bridge uses, or the details of one.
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
            // The account can also be removed in Terminal. A failed read proves nothing.
            .onChange(of: bridge.connections) { connections in
                if bridge.snapshot?.modelsError == nil, bridge.snapshot != nil,
                   !connections.contains(where: { $0.id == navigation.connection }) {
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
                                ? "Use a subscription you already have or an API key, then choose your models."
                                : "Install the bridge in General before adding a provider."
                        )
                    }
                }
            } else {
                Section {
                    Label(
                        "Subscriptions and API keys work side by side. When the same model is available from several accounts, each one gets its own name in Codex.",
                        systemImage: "info.circle"
                    )
                    .foregroundStyle(.secondary)
                }
            }
            if !bridge.connections.isEmpty { accounts }
        }
        .formStyle(.grouped)
    }

    /// Every connection, whatever its method.
    private var accounts: some View {
        Section {
            ForEach(bridge.connections) { connection in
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
                Text("Connected providers")
                Spacer()
                Text(summary).font(.callout).fontWeight(.regular).foregroundStyle(.secondary)
            }
        }
    }

    /// How many accounts there are and how many models Codex shows.
    private var summary: String {
        let accounts = bridge.connections.count
        let models = bridge.connections.flatMap(bridge.models(of:)).filter(bridge.isVisible).count
        return "\(accounts) account\(accounts == 1 ? "" : "s") · \(models) model\(models == 1 ? "" : "s")"
    }
}
