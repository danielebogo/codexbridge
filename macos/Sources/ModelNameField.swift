import SwiftUI

/// Edits a model's name in the picker. An empty name restores the original one.
struct ModelNameField: View {
    /// The model to rename.
    let model: BridgeModel

    /// Saves the name.
    @ObservedObject var bridge: BridgeController

    /// The text being edited.
    @State private var draft: String

    /// Whether a rename is running, so finishing it does not start another one.
    @State private var isSaving = false

    /// Whether the user is typing.
    @FocusState private var isFocused: Bool

    /// Starts from the current name.
    init(
        model: BridgeModel,
        bridge: BridgeController
    ) {
        self.model = model
        self.bridge = bridge
        _draft = State(initialValue: model.name)
    }

    var body: some View {
        TextField(
            "Name in Codex",
            text: $draft,
            prompt: Text(model.originalName ?? model.name)
        )
        .labelsHidden()
        .textFieldStyle(.roundedBorder)
        .focused($isFocused)
        .onSubmit(save)
        .onExitCommand {
            draft = model.name
            isFocused = false
        }
        .onChange(of: isFocused) { if !$0 { save() } }
        .onChange(of: model.name) { if !isFocused { draft = $0 } }
        // A name entered while the bridge was busy is saved once it is free.
        .onChange(of: bridge.operation == nil) { if $0 && !isFocused { save() } }
        .disabled(bridge.installation != .bundled)
        .accessibilityLabel("Name of \(model.originalName ?? model.name) in Codex")
        .help("Leave empty to use the original name")
    }

    /// Saves a changed name, then shows the one the bridge kept, unless the user typed another one meanwhile.
    private func save() {
        let name = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if isSaving || name == model.name { return }
        isSaving = true
        Task {
            let hasRun = await bridge.rename(
                model,
                to: name
            )
            isSaving = false
            // A name typed while this one was saved is newer: it stays, and is saved now or when the field is left.
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) != name {
                if !isFocused { save() }
                return
            }
            if hasRun, let saved = bridge.snapshot?.models.first(where: { $0.id == model.id }) { draft = saved.name }
        }
    }
}
