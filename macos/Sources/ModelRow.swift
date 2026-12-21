import SwiftUI

/// A model in Settings with its switch and its name in the picker.
struct ModelRow: View {
    /// The height of every row, which lets a short table end after its last one.
    static let height: CGFloat = 46

    /// The model to show.
    let entry: ModelListEntry

    /// Whether Codex can also reach the same model another way.
    let isDuplicate: Bool

    /// Adds, shows, hides and renames the model.
    @ObservedObject var bridge: BridgeController

    /// Whether this model is being added, which asks its provider first.
    @State private var isAdding = false

    var body: some View {
        ModelTableRow {
            Toggle("Show \(entry.name) in Codex", isOn: isEnabled)
                .toggleStyle(.switch)
                .controlSize(.mini)
                .labelsHidden()
                .disabled(!canToggle)
        } model: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(entry.name).fontWeight(.medium)
                    if entry.isNew { StatusChip(text: "New", tint: .purple) }
                }
                Text(entry.identity.model)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .truncationMode(.middle)
                    .help(entry.identity.model)
            }
        } route: {
            HStack(spacing: 7) {
                ProviderLogo(
                    provider: entry.identity.provider,
                    size: 20
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text(bridge.accountName(of: entry.identity)).font(.callout)
                    MethodChip(method: method)
                }
            }
        } name: {
            if let route = entry.route {
                ModelNameField(
                    model: route,
                    bridge: bridge
                )
            } else {
                Text(isAdding ? "Adding…" : "Not added").foregroundStyle(.secondary)
            }
        } context: {
            Text(context ?? "—")
                .font(.callout.monospacedDigit())
                .foregroundStyle(context == nil ? .tertiary : .primary)
                .accessibilityLabel(context.map { "Context \($0)" } ?? "Context unknown")
        } capabilities: {
            capabilities
        }
        .frame(height: Self.height)
        .overlay(alignment: .leading) {
            if isDuplicate {
                Capsule().fill(Color.accentColor).frame(width: 3, height: 26).padding(.leading, 3).accessibilityHidden(true)
            }
        }
    }

    /// Shows or hides a configured model, or adds one that is not configured.
    private var isEnabled: Binding<Bool> {
        Binding {
            entry.route.map(bridge.isVisible) ?? isAdding
        } set: { isOn in
            if let route = entry.route {
                bridge.setVisibility(
                    isOn,
                    of: route
                )
            } else if isOn {
                isAdding = true
                Task {
                    await bridge.addModel(entry.identity)
                    isAdding = false
                }
            }
        }
    }

    /// Whether the switch can act now. Adding a model cannot wait behind another change, and an account that is
    /// turned off keeps all its models out.
    private var canToggle: Bool {
        if let connection = bridge.connections.first(where: { $0.id == entry.identity.account }), !bridge.isEnabled(connection) { return false }
        return entry.route == nil ? bridge.installation == .bundled && bridge.operation == nil : bridge.canChangeVisibility
    }

    /// How the bridge reaches the model. Only signed-in tools report catalogs before they are configured.
    private var method: BridgeConnection.Method? {
        guard let connection = bridge.connections.first(where: { $0.id == entry.identity.account }) else { return .cli }
        return connection.knownMethod
    }

    /// The context window in thousands or millions of tokens.
    private var context: String? {
        entry.route?.contextWindow?.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_US")))
    }

    /// Dims what the model does not support, so the icons stay aligned.
    @ViewBuilder private var capabilities: some View {
        if entry.route != nil {
            HStack(spacing: 7) {
                ForEach(ModelCapability.allCases) { capability in
                    let isSupported = entry.capabilities.contains(capability)
                    Image(systemName: capability.symbol)
                        .foregroundStyle(isSupported ? .secondary : .quaternary)
                        .accessibilityHidden(!isSupported)
                        .accessibilityLabel(capability.rawValue)
                }
            }
        } else {
            Text("—").foregroundStyle(.tertiary).accessibilityLabel("Capabilities unknown")
        }
    }
}
