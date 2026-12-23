import Testing

// Failure modes:
// - A field focused but untouched that saves its old name over a rename made in Terminal
// - A name the user is typing replaced by one the bridge reports
// - Reverting a name while its replacement is still being saved
// - An edit with only trailing spaces overwriting a later external rename
// - Text typed back to the saved name that is saved again
struct ModelNameDraftTests {
    @Test func test_adopt_untouched_takesTheReportedName() {
        var draft = ModelNameDraft(name: "Opus")

        draft.adopt("Work Opus")

        #expect(draft.text == "Work Opus")
        #expect(!draft.isEdited)
    }

    @Test func test_adopt_edited_keepsTheTypedName() {
        var draft = ModelNameDraft(name: "Opus")
        draft.text = "Fast Opus"

        draft.adopt("Work Opus")

        #expect(draft.text == "Fast Opus")
        #expect(draft.isEdited)
    }

    @Test func test_saved_revertedWhileSaving_keepsTheOriginalAsAPendingEdit() {
        var draft = ModelNameDraft(name: "Opus")
        draft.text = "Work Opus"
        let submitted = draft.text
        draft.text = "Opus"

        draft.saved(submitted: submitted, reported: "Work Opus")

        #expect(draft.text == "Opus")
        #expect(draft.isEdited)
    }

    @Test func test_submission_onlyWhitespaceChanged_followsTheNextExternalRename() {
        var draft = ModelNameDraft(name: "Opus")
        draft.text = "Opus "

        let submitted = draft.submission(currentName: "Opus")
        draft.adopt("Work Opus")

        #expect(submitted == nil)
        #expect(draft.text == "Work Opus")
        #expect(!draft.isEdited)
    }

    @Test func test_isEdited_typedBackToTheName_isUntouched() {
        var draft = ModelNameDraft(name: "Opus")

        draft.text = "Opu"
        draft.text = "Opus"

        #expect(!draft.isEdited)
    }
}
