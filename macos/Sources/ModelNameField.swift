import SwiftUI

/// Edits a model's name in the picker. An empty name restores the original one.
struct ModelNameField: View {
    /// The model to rename.
    let model: BridgeModel

    /// Saves the name.
    @ObservedObject var bridge: BridgeController

    /// The text being edited, and whether the user changed it.
    @State private var draft: ModelNameDraft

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
        _draft = State(initialValue: ModelNameDraft(name: model.name))
    }

    var body: some View {
        TextField(
            "Name in Codex",
            text: $draft.text,
            prompt: Text(model.originalName ?? model.name)
        )
        .labelsHidden()
        .textFieldStyle(.roundedBorder)
        .focused($isFocused)
        .onSubmit(save)
        .onExitCommand {
            draft = ModelNameDraft(name: currentName)
            isFocused = false
        }
        // Leaving an untouched field shows the latest name instead of saving the one it started with.
        .onChange(of: isFocused) { focused in
            if focused { return }
            if draft.isEdited {
                save()
            } else {
                draft.adopt(currentName)
            }
        }
        // A name the bridge reports during a save is older than what the user may be typing.
        .onChange(of: model.name) { if !isSaving { draft.adopt($0) } }
        // A name entered while the bridge was busy is saved once it is free.
        .onChange(of: bridge.operation == nil) { if $0 && !isFocused && draft.isEdited { save() } }
        .disabled(bridge.installation != .bundled)
        .accessibilityLabel("Name of \(model.originalName ?? model.name) in Codex")
        .help("Leave empty to use the original name")
    }

    /// The name the bridge holds now. It is newer than `model` while a save runs, because the view that started the
    /// save keeps the model it had then.
    private var currentName: String {
        bridge.snapshot?.models.first(where: { $0.id == model.id })?.name ?? model.name
    }

    /// Saves a changed name, then shows the one the bridge kept, unless the user typed another one meanwhile.
    private func save() {
        guard !isSaving, let submitted = draft.submission(currentName: currentName) else { return }
        isSaving = true
        Task {
            let hasRun = await bridge.rename(
                model,
                to: submitted.name
            )
            isSaving = false
            guard hasRun else { return }
            draft.saved(
                submitted: submitted.text,
                reported: currentName
            )
            if !isFocused && draft.isEdited { save() }
        }
    }
}
