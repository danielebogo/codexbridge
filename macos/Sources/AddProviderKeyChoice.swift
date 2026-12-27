import SwiftUI

/// Lets the user connect with a subscription or an API key, for a provider that takes both.
struct AddProviderKeyChoice: View {
    /// The provider to connect.
    let listing: ProviderListing

    /// Holds the choice.
    @ObservedObject var flow: AddProviderFlow

    var body: some View {
        if listing.apiKey != nil {
            AddProviderFormRow(label: "Connect with") {
                Picker("Connect with", selection: isUsingKey) {
                    Text("Subscription").tag(false)
                    Text("API key").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .disabled(flow.isBusy)
            }
        }
    }

    /// The choice, which starts the step again when it changes.
    private var isUsingKey: Binding<Bool> {
        Binding(
            get: { flow.isUsingKey },
            set: { isKey in Task { await flow.connect(withKey: isKey) } }
        )
    }
}
