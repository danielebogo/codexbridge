import CoreGraphics

/// Positions a side panel next to the row that opened it, in screen coordinates.
enum SidePanelPlacement {
    /// The space between the side panel and the panel that contains the row.
    private static let gap: CGFloat = 6

    /// How far the side panel rises above the row, which lines its first entry up with the row.
    private static let rise: CGFloat = 24

    /// The space kept free at the edges of the screen.
    private static let margin: CGFloat = 8

    /// Prefers the trailing side, then the leading side, and always stays on screen.
    ///
    /// - Parameters:
    ///   - size: The size of the side panel.
    ///   - row: The frame of the row.
    ///   - inset: The distance from the row to the edges of the panel that contains it.
    ///   - screen: The usable area of the screen.
    static func frame(
        size: CGSize,
        row: CGRect,
        inset: CGFloat,
        screen: CGRect
    ) -> CGRect {
        let area = screen.insetBy(dx: margin, dy: margin)
        let trailing = row.maxX + inset + gap
        let leading = row.minX - inset - gap - size.width
        let x = trailing + size.width <= area.maxX || leading < area.minX ? trailing : leading
        let y = row.maxY + rise - size.height
        return CGRect(
            x: max(area.minX, min(x, area.maxX - size.width)),
            y: max(area.minY, min(y, area.maxY - size.height)),
            width: size.width,
            height: size.height
        )
    }
}
