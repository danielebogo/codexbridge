import SwiftUI

/// Connects an OpenAI-compatible API or OpenRouter with a name, an address and a key, and tests it.
struct AddProviderApiStep: View {
    /// Holds the entries and runs the test.
    @ObservedObject var flow: AddProviderFlow

    /// Knows whether the test reached the provider.
    @ObservedObject var monitor: BridgeMonitor

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 14) {
            row("Name", hint: "Shown in Settings and after this provider’s model names in Codex.") {
                TextField("Name", text: $flow.accountName, prompt: Text(flow.method == .openRouter ? "OpenRouter" : "Studio vLLM"))
            }
            if flow.method == .api {
                row("Base URL", hint: "The bridge adds /chat/completions and /models. Use https unless the server runs on this Mac.") {
                    TextField("Base URL", text: $flow.apiBaseUrl, prompt: Text("https://api.example.com/v1"))
                        .font(.system(.body, design: .monospaced))
                }
            }
            row("API key", hint: "Saved in a file only you can read, and kept out of Time Machine and logs.") {
                SecureField("API key", text: $flow.apiKey)
            }
            GridRow {
                Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                VStack(alignment: .leading, spacing: 8) {
                    Button { Task { await flow.connectApi() } } label: { Label("Test Connection", systemImage: "bolt.horizontal.circle") }
                        .fixedSize()
                        .disabled(!flow.canConnectApi || flow.isBusy)
                    result
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .textFieldStyle(.roundedBorder)
        .disabled(flow.isBusy)
    }

    /// A labelled field with a short explanation under it.
    private func row<Field: View>(
        _ label: String,
        hint: String,
        @ViewBuilder field: () -> Field
    ) -> some View {
        GridRow {
            Text(label)
                .foregroundStyle(.secondary)
                .gridColumnAlignment(.trailing)
            VStack(alignment: .leading, spacing: 5) {
                field()
                Text(hint)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// What the last test found.
    @ViewBuilder private var result: some View {
        switch flow.account.flatMap({ monitor.accountStates[$0] }) {
        case .signedIn:
            Label("Connected. \(flow.offeredModels.count) models found.", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case .signedOut:
            Label("The key was refused. Check it and test again.", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
        case .failed, .notInstalled:
            Label("Couldn’t connect. Check the address and test again.", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
        case nil:
            EmptyView()
        }
    }
}
