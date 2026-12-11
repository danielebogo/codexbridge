import Testing

// Failure modes:
// - A list that opens for every row the pointer crosses
// - A list that closes while the pointer travels to it
// - A row reported as left after the next one was entered
// - A delayed change that arrives after the panel closed
// - A list in use from the keyboard replaced by a pointer passing over another row
@MainActor
struct ProviderDisclosureTests {
    /// Makes a disclosure whose delays end at once.
    private func makeDisclosure() -> ProviderDisclosure {
        ProviderDisclosure { _ in }
    }

    /// Makes a disclosure with an open list, whose later delays last until the suspension is released.
    private func makeOpenDisclosure(_ suspension: MockSuspension) async -> ProviderDisclosure {
        var isOpening = true
        let disclosure = ProviderDisclosure { _ in
            if !isOpening { await suspension.hold() }
        }
        disclosure.pointerEntered(.row("grok"))
        await disclosure.pendingChange?.value
        isOpening = false
        return disclosure
    }

    @Test func test_pointer_restingOnARow_opensItsList() async {
        let disclosure = makeDisclosure()

        disclosure.pointerEntered(.row("grok"))
        #expect(disclosure.openProvider == nil)
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "grok")
        #expect(!disclosure.isPinned)
    }

    @Test func test_pointer_crossingARow_doesNotOpenItsList() async {
        let suspension = MockSuspension()
        let disclosure = ProviderDisclosure { _ in await suspension.hold() }

        disclosure.pointerEntered(.row("grok"))
        let opening = disclosure.pendingChange
        await suspension.reached()
        disclosure.close()
        suspension.release()
        await opening?.value

        #expect(disclosure.openProvider == nil)
    }

    @Test func test_pointer_movingFromTheRowToItsList_keepsItOpen() async {
        let suspension = MockSuspension()
        let disclosure = await makeOpenDisclosure(suspension)

        disclosure.pointerExited(.row("grok"))
        let closing = disclosure.pendingChange
        await suspension.reached()
        disclosure.pointerEntered(.list)
        suspension.release()
        await closing?.value

        #expect(disclosure.openProvider == "grok")
    }

    @Test func test_pointer_leavingTheList_closesIt() async {
        let disclosure = makeDisclosure()
        disclosure.pointerEntered(.row("grok"))
        await disclosure.pendingChange?.value

        disclosure.pointerEntered(.list)
        disclosure.pointerExited(.list)
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == nil)
    }

    @Test func test_pointer_previousRowExitReportedLate_opensTheNextList() async {
        let disclosure = makeDisclosure()
        disclosure.pointerEntered(.row("grok"))
        await disclosure.pendingChange?.value

        disclosure.pointerEntered(.row("claude"))
        disclosure.pointerExited(.row("grok"))
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "claude")
    }

    @Test func test_select_pinnedList_staysOpenWithoutThePointer() async {
        let disclosure = makeDisclosure()
        disclosure.pointerEntered(.row("grok"))
        disclosure.select("grok")

        disclosure.pointerExited(.row("grok"))
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "grok")
        #expect(disclosure.isPinned)
    }

    @Test func test_pointer_restingOnAnotherRow_keepsThePinnedList() async {
        let disclosure = makeDisclosure()
        disclosure.select("grok")

        disclosure.pointerEntered(.row("claude"))
        await disclosure.pendingChange?.value
        disclosure.pointerExited(.row("claude"))
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "grok")
        #expect(disclosure.isPinned)
    }

    @Test func test_pointer_restingOnAnotherRow_switchesAListOpenedByThePointer() async {
        let disclosure = makeDisclosure()
        disclosure.pointerEntered(.row("grok"))
        await disclosure.pendingChange?.value

        disclosure.pointerEntered(.row("claude"))
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "claude")
        #expect(!disclosure.isPinned)
    }

    @Test func test_select_anotherProvider_replacesThePinnedList() {
        let disclosure = makeDisclosure()
        disclosure.select("grok")

        disclosure.select("claude")

        #expect(disclosure.openProvider == "claude")
        #expect(disclosure.isPinned)
    }

    @Test func test_pointer_afterThePinnedListCloses_opensListsAgain() async {
        let disclosure = makeDisclosure()
        disclosure.select("grok")
        disclosure.pointerEntered(.row("claude"))
        disclosure.close()

        disclosure.pointerEntered(.row("claude"))
        await disclosure.pendingChange?.value

        #expect(disclosure.openProvider == "claude")
        #expect(!disclosure.isPinned)
    }

    @Test func test_select_listOpenedByThePointer_pinsItBeforeClosingIt() async {
        let disclosure = makeDisclosure()
        disclosure.pointerEntered(.row("grok"))
        await disclosure.pendingChange?.value

        disclosure.select("grok")
        #expect(disclosure.openProvider == "grok")
        disclosure.select("grok")

        #expect(disclosure.openProvider == nil)
    }

    @Test func test_close_delayedChange_isDiscarded() async {
        let suspension = MockSuspension()
        let disclosure = await makeOpenDisclosure(suspension)
        disclosure.pointerEntered(.row("claude"))
        let switching = disclosure.pendingChange
        await suspension.reached()

        disclosure.close()
        suspension.release()
        await switching?.value

        #expect(disclosure.openProvider == nil)
    }
}
