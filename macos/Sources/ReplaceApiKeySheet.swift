import SwiftUI

/// Replaces the key of an API account. The key reaches the bridge on standard input, and this sheet forgets it once saved.
struct ReplaceApiKeySheet: View {
    /// The account whose key changes.
    let connection: BridgeConnection

    /// Saves the key.
    @ObservedObject var bridge: BridgeController

    /// Tests the account again once the key is saved.
    let monitor: BridgeMonitor

    /// Forgets the old key's balance and reads the new one.
    let alerts: ProviderAlerts

    /// Closes the sheet.
    @Environment(\.dismiss) private var dismiss

    /// The key being typed.
    @State private var key = ""

    /// Whether the key is being saved.
    @State private var isSaving = false

    /// Why the last save failed.
    @State private var issue: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Replace the API key for \(connection.name)").font(.headline)
            SecureField("API key", text: $key)
                .textFieldStyle(.roundedBorder)
                .disabled(isSaving)
            Label("Saved in a file only you can read, and kept out of Time Machine and logs.", systemImage: "lock.fill")
                .font(.callout)
                .foregroundStyle(.secondary)
            if let issue {
                Label(issue, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                if isSaving { ProgressView().controlSize(.small) }
                Spacer()
                // A save that started cannot be stopped, so the sheet stays until it ends.
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(isSaving)
                Button("Save") { save() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(key.isEmpty || isSaving)
            }
        }
        .padding(20)
        .frame(width: 420)
        .interactiveDismissDisabled(isSaving)
    }

    /// Saves the key as submitted, then reads the new balance and checks that the provider accepts it.
    private func save() {
        if isSaving { return }
        let submitted = key
        isSaving = true
        issue = nil
        Task {
            await bridge.waitUntilIdle()
            let isSaved = await bridge.replaceApiKey(
                of: connection,
                with: submitted
            )
            isSaving = false
            guard isSaved else {
                issue = bridge.issue ?? "Could not save the key."
                return
            }
            key = ""
            dismiss()
            // The monitor learns about the new key at once, not after the balance was read: by then the account can
            // have another key, or be gone.
            async let credits: Void = alerts.replacedKey(of: connection.id)
            await monitor.checkChangedAccount(connection.id)
            await credits
        }
    }
}
