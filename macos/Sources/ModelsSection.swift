import SwiftUI

/// New models, the configured providers, and discovery of more models.
struct ModelsSection: View {
    /// Supplies the configured models and changes them.
    @ObservedObject var bridge: BridgeController

    /// Decides which provider's list is open.
    @ObservedObject var disclosure: ProviderDisclosure

    /// New models the user has not added.
    let newModels: [DiscoveredModel]

    /// Hides the new models without adding them.
    let dismissNewModels: () -> Void

    var body: some View {
        let providers = bridge.providers
        VStack(alignment: .leading, spacing: 8) {
            if !newModels.isEmpty { announcement }
            if providers.isEmpty {
                Text("Sign in to Claude Code, Grok or Google Antigravity, then add models.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 2)
            } else {
                Text("Providers")
                    .font(.callout.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.leading, 2)
                    .accessibilityAddTraits(.isHeader)
            }
            PanelCard {
                ForEach(providers) { provider in
                    VStack(spacing: 0) {
                        ProviderRow(
                            provider: provider,
                            bridge: bridge,
                            disclosure: disclosure
                        )
                        Divider().padding(.leading, PanelLayout.rowInset)
                    }
                }
                addButton
            }
        }
        .onDisappear { disclosure.close() }
    }

    /// Names the new models and explains how to use them.
    private var announcement: some View {
        PanelCard {
            VStack(alignment: .leading, spacing: 4) {
                NewModelNames(names: newModels.map(\.name))
                HStack {
                    Text("Choose Add Models to use \(newModels.count == 1 ? "it" : "them").")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Dismiss", action: dismissNewModels)
                        .buttonStyle(.borderless)
                }
            }
            .padding(.horizontal, PanelLayout.rowInset)
            .padding(.vertical, 8)
        }
    }

    /// Discovers the models of every signed-in provider.
    private var addButton: some View {
        Button { Task { await bridge.addModels() } } label: {
            Label("Add Models", systemImage: "plus")
                .fontWeight(.medium)
                .foregroundStyle(Color.accentColor)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, PanelLayout.rowInset)
                .frame(height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(bridge.installation != .bundled || bridge.operation != nil)
    }
}
