import CoreGraphics
import Testing

// Failure modes:
// - A list opened past the edge of the screen, where a menu bar item often sits
// - A long list pushed below the bottom of the screen
struct SidePanelPlacementTests {
    /// A list as wide as the real one.
    private let size = CGSize(width: 244, height: 300)

    /// The usable area of a small display.
    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 870)

    /// Places the list beside a row at the given position.
    private func frame(x: CGFloat, y: CGFloat = 600) -> CGRect {
        SidePanelPlacement.frame(
            size: size,
            row: CGRect(x: x, y: y, width: 308, height: 50),
            inset: 16,
            screen: screen
        )
    }

    @Test func test_frame_roomOnTheRight_opensOutsideThePanel() {
        #expect(frame(x: 400).minX == CGFloat(730))
    }

    @Test func test_frame_noRoomOnTheRight_opensOnTheLeft() {
        #expect(frame(x: 1100).maxX == CGFloat(1078))
    }

    @Test(arguments: [CGFloat(0), 400, 1100])
    func test_frame_rowNearTheBottom_staysOnScreen(x: CGFloat) {
        #expect(screen.contains(frame(x: x, y: 20)))
    }
}
