import SwiftUI

/// The accounts the bridge uses, grouped by how it reaches them.
struct ProvidersSettings: View {
    /// Supplies the connections and their models.
    @ObservedObject private var bridge: BridgeController

    /// Opens the models of a connection.
    private let navigation: SettingsNavigation

    /// Observes the services it presents.
    init(services: AppServices) {
        bridge = services.bridge
        navigation = services.navigation
    }

    var body: some View {
        Form {
            if bridge.connections.isEmpty {
                Section {
                    LabeledContent {
                        Button("Show Models") {
                            navigation.modelFilter = ModelFilter(scope: .all)
                            navigation.section = .models
                        }
                    } label: {
                        SettingsRowLabel(
                            title: "No providers yet",
                            detail: "Sign in to Claude Code, Grok or Google Antigravity in Terminal, then turn on the models you want."
                        )
                    }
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
                ForEach(connections) { row($0) }
            } header: {
                HStack {
                    Text(title)
                    Spacer()
                    Text(detail).font(.callout).fontWeight(.regular).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// A connection that opens its models.
    private func row(_ connection: BridgeConnection) -> some View {
        let models = bridge.models(of: connection)
        let visible = models.filter(bridge.isVisible).count
        return Button { navigation.showModels(ofAccount: connection.id) } label: {
            HStack(spacing: 11) {
                ProviderLogo(
                    provider: connection.provider,
                    size: 28
                )
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 7) {
                        Text(connection.name)
                        MethodChip(method: connection.knownMethod)
                    }
                    Text(detail(connection)).font(.callout).foregroundStyle(.secondary)
                }
                Spacer()
                StatusChip(
                    text: models.isEmpty ? "No models" : "\(visible) of \(models.count) models",
                    tint: visible > 0 ? .green : .secondary
                )
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows its models")
    }

    /// Which login the connection uses.
    private func detail(_ connection: BridgeConnection) -> String {
        let provider = BridgeProvider.names[connection.provider] ?? connection.provider
        return connection.id == connection.provider ? "Default login" : "\(provider) · separate login"
    }
}
