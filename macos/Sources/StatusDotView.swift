import AppKit

/// The colored dot over the lower-right corner of the menu bar icon.
///
/// A separate view keeps its color, because AppKit tints the icon itself as a template image.
@MainActor
final class StatusDotView: NSView {
    /// The dot's diameter on the 18-point icon.
    private static let diameter: CGFloat = 5.5

    /// The state to draw, or nil to hide the dot.
    var indicator: BridgeIndicator? {
        didSet {
            isHidden = indicator == nil
            needsDisplay = true
        }
    }

    /// Adds a hidden dot to a status item's button, positioned from the center where the icon is drawn.
    init(over button: NSView) {
        super.init(frame: .zero)
        isHidden = true
        translatesAutoresizingMaskIntoConstraints = false
        button.addSubview(self)
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: Self.diameter),
            heightAnchor.constraint(equalToConstant: Self.diameter),
            trailingAnchor.constraint(equalTo: button.centerXAnchor, constant: 9.9),
            bottomAnchor.constraint(equalTo: button.centerYAnchor, constant: 6.9),
        ])
        // The button already describes the state.
        setAccessibilityElement(false)
    }

    /// Not supported: the dot is only created in code.
    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("StatusDotView is only created in code.")
    }

    /// Fills the dot with the color of the indicator, or draws nothing without one.
    override func draw(_ dirtyRect: NSRect) {
        guard let color else { return }
        color.setFill()
        NSBezierPath(ovalIn: bounds).fill()
    }

    /// Leaves every click to the button below.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    /// The approved color of each state.
    private var color: NSColor? {
        switch indicator {
        case .notResponding: return .systemRed
        case .stopped: return .systemGray
        case .update: return .systemBlue
        case .newModels: return .systemPurple
        case nil: return nil
        }
    }
}
