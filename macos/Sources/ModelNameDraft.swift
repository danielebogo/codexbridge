import Foundation

/// The text of a model's name field, and whether the user changed it.
///
/// A field the user has not touched follows the names the bridge reports, even while it has focus, so leaving it
/// cannot save an old name over a rename made elsewhere, such as in Terminal.
struct ModelNameDraft: Equatable {
    /// The text in the field.
    var text: String

    /// The latest name the bridge reported, which the text started from unless the user changed it.
    private(set) var name: String

    /// Starts from a name, untouched.
    init(name: String) {
        text = name
        self.name = name
    }

    /// Whether the text differs from the latest reported name, so there is something to save.
    var isEdited: Bool { normalizedText != name }

    /// The picker ignores spaces at the edges of a name. An empty name restores the original.
    private var normalizedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Returns the draft to submit, or nil when the field already represents the current name.
    mutating func submission(currentName: String) -> (text: String, name: String)? {
        guard isEdited, normalizedText != currentName else {
            self = ModelNameDraft(name: currentName)
            return nil
        }
        return (text, normalizedText)
    }

    /// Takes a name the bridge reports. Text the user changed stays as typed.
    mutating func adopt(_ reported: String) {
        if !isEdited { text = reported }
        name = reported
    }

    /// Adopts the confirmed name after a save, preserving edits made after submission.
    mutating func saved(
        submitted: String,
        reported: String
    ) {
        if text == submitted { text = reported }
        name = reported
    }
}
