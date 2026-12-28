import SwiftUI

/// Changes the models an account names itself, such as Azure deployments.
struct EditModelNamesSheet: View {
    /// The account whose models change.
    let connection: BridgeConnection

    /// Saves the names.
    @ObservedObject var bridge: BridgeController

    /// Reads the account's models again once the names are saved.
    let monitor: BridgeMonitor

    /// Closes the sheet.
    @Environment(\.dismiss) private var dismiss

    /// The names being typed, separated by commas.
    @State private var names: String

    /// Whether the names are being saved.
    @State private var isSaving = false

    /// Why the last save failed.
    @State private var issue: String?

    /// Starts from the names already saved.
    init(
        connection: BridgeConnection,
        bridge: BridgeController,
        monitor: BridgeMonitor
    ) {
        self.connection = connection
        self.bridge = bridge
        self.monitor = monitor
        _names = State(initialValue: connection.modelNames?.joined(separator: ", ") ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Models of \(connection.name)").font(.headline)
            TextField("Model names", text: $names)
                .textFieldStyle(.roundedBorder)
                .font(.system(.body, design: .monospaced))
                .disabled(isSaving)
            Text("Separate the names with commas, then turn the new ones on in Models. A name you take out leaves the models already in Codex as they are.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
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
                    .disabled(names.trimmingCharacters(in: .whitespaces).isEmpty || isSaving)
            }
        }
        .padding(20)
        .frame(width: 420)
        .interactiveDismissDisabled(isSaving)
    }

    /// Saves the names as submitted, then reads what the account offers.
    private func save() {
        if isSaving { return }
        let submitted = names
        isSaving = true
        issue = nil
        Task {
            await bridge.waitUntilIdle()
            let isSaved = await bridge.replaceModelNames(
                of: connection,
                with: submitted
            )
            isSaving = false
            guard isSaved else {
                issue = bridge.issue ?? "Could not save the names."
                return
            }
            dismiss()
            let saved = submitted.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            await monitor.checkChangedAccount(
                connection.id,
                modelNames: Set(saved)
            )
        }
    }
}
