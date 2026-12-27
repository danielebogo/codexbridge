import SwiftUI

/// Connects a provider with an API key and whatever else it asks for, and tests it.
struct AddProviderApiStep: View {
    /// The provider to connect.
    let listing: ProviderListing

    /// Holds the entries and runs the test.
    @ObservedObject var flow: AddProviderFlow

    /// Knows whether the test reached the provider.
    @ObservedObject var monitor: BridgeMonitor

    /// Whether the user is typing the address, so that leaving the field confirms it.
    @FocusState private var isEditingAddress: Bool

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 14) {
            AddProviderKeyChoice(
                listing: listing,
                flow: flow
            )
            AddProviderFormRow(label: "Name", hint: "Shown in Settings and after this provider’s model names in Codex.") {
                TextField("Name", text: $flow.accountName, prompt: Text(flow.suggestedName ?? "Studio vLLM"))
            }
            if let endpoints = listing.endpoints {
                AddProviderFormRow(label: "Address", hint: flow.apiBaseUrl) {
                    Picker("Address", selection: $flow.apiBaseUrl) {
                        ForEach(endpoints, id: \.baseUrl) { Text($0.name).tag($0.baseUrl) }
                    }
                    .labelsHidden()
                    .fixedSize()
                }
            }
            if let address = listing.address {
                AddProviderFormRow(label: address.label, hint: address.hint) {
                    TextField(address.label, text: $flow.apiBaseUrl, prompt: Text(address.example))
                        .font(.system(.body, design: .monospaced))
                        .focused($isEditingAddress)
                        .onSubmit { flow.confirmAddress() }
                        .onChange(of: isEditingAddress) { if !$0 { flow.confirmAddress() } }
                }
            }
            AddProviderFormRow(
                label: "API key",
                hint: "Saved in a file only you can read, and kept out of Time Machine and logs.",
                link: listing.keyPage.map { ("Get a key", $0) }
            ) {
                SecureField("API key", text: $flow.apiKey, prompt: Text("Paste your key"))
            }
            if let names = listing.modelNames {
                AddProviderFormRow(label: names.label, hint: names.hint) {
                    TextField(names.label, text: $flow.modelNames, prompt: Text(names.example))
                        .font(.system(.body, design: .monospaced))
                }
            }
            GridRow {
                Color.clear.frame(width: 0, height: 0)
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        Button { Task { await flow.connectApi() } } label: { Label("Test Connection", systemImage: "bolt.horizontal.circle") }
                            .fixedSize()
                            .disabled(!flow.canConnectApi || flow.isBusy)
                        if let missing = flow.missingDetail { Text(missing).foregroundStyle(.secondary) }
                    }
                    result
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if flow.isUsingKey {
                AddProviderFormRow(label: "Runs through") {
                    AddProviderToolCard(
                        flow: flow,
                        monitor: monitor
                    )
                }
            }
            AddProviderFormRow(label: "Billing", hint: listing.note) {
                Text(flow.isUsingKey ? listing.keyBillingSummary : listing.billingSummary(at: flow.apiBaseUrl))
            }
        }
        .textFieldStyle(.roundedBorder)
        .disabled(flow.isBusy)
    }

    /// What the last test found.
    @ViewBuilder private var result: some View {
        switch flow.account.flatMap({ monitor.accountStates[$0] }) {
        case .signedIn where flow.isKeyUnproved:
            Label("\(modelCount) found, but this provider lists them to anyone. A wrong key would show only at your first message.", systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .fixedSize(horizontal: false, vertical: true)
        case .signedIn:
            Label("Connected. \(modelCount) found.", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case .signedOut:
            Label("The key was refused. Check it and test again.", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
        case .failed, .notInstalled:
            Label("Couldn’t connect. Check the details above and test again.", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
        case nil:
            EmptyView()
        }
    }

    /// How many models the account offers.
    private var modelCount: String {
        let count = flow.offeredModels.count
        return "\(count) model\(count == 1 ? "" : "s")"
    }
}
