import SwiftUI

/// Asks which server of a provider to use, for a tool that can reach more than one. It can stay empty.
struct AddProviderHostRow: View {
    /// The field's name and explanation.
    let host: ProviderListing.Field

    /// Holds the address.
    @ObservedObject var flow: AddProviderFlow

    /// Whether the user is typing the host, so that leaving the field confirms it.
    @FocusState private var isEditing: Bool

    var body: some View {
        AddProviderFormRow(label: host.label, hint: host.hint) {
            TextField(host.label, text: $flow.apiBaseUrl, prompt: Text(host.example))
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .focused($isEditing)
                .onSubmit { flow.confirmAddress() }
                .onChange(of: isEditing) { if !$0 { flow.confirmAddress() } }
                .disabled(flow.isBusy)
            if let refusal = flow.hostRefusal { Text(refusal).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
        }
    }
}
