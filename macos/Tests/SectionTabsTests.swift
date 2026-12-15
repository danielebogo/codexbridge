import SwiftUI
import Testing

// Failure modes:
// - A click that does not select its section
// - Arrow keys that leave the sections or wrap around
@MainActor
struct SectionTabsTests {
    @Test func test_tabs_click_selectsTheSection() async throws {
        let panel = BridgePanel()
        let window = PanelTestWindow(SectionTabs(
            section: Binding { panel.section } set: { panel.section = $0 },
            shownModels: 3,
            newModels: 0
        ))

        try window.click(CGPoint(x: 170, y: 15))
        for _ in 0..<100 where panel.section == .bridge { try await Task.sleep(for: .milliseconds(10)) }

        #expect(panel.section == .models)

        try window.click(CGPoint(x: 280, y: 15))
        for _ in 0..<100 where panel.section == .models { try await Task.sleep(for: .milliseconds(10)) }

        #expect(panel.section == .folderAccess)
    }

    @Test func test_section_neighbors_stopAtEitherEnd() {
        #expect(BridgeSection.bridge.next == .models)
        #expect(BridgeSection.models.previous == .bridge)
        #expect(BridgeSection.bridge.previous == .bridge)
        #expect(BridgeSection.models.next == .folderAccess)
        #expect(BridgeSection.folderAccess.previous == .models)
        #expect(BridgeSection.folderAccess.next == .folderAccess)
    }
}
