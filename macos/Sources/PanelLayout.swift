import CoreGraphics

/// Dimensions shared by the panel and the lists that open beside it.
enum PanelLayout {
    /// The width of the panel.
    static let width: CGFloat = 340

    /// The space between the panel's edges and its content.
    static let inset: CGFloat = 16

    /// The space between a card's edges and its rows.
    static let rowInset: CGFloat = 12

    /// The rounding of a card and of the rows it contains.
    static let cardRadius: CGFloat = 11
}
