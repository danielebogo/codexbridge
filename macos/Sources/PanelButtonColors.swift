import AppKit

/// A button's fill, and a label color that stays readable on it whatever accent color the user chose.
struct PanelButtonColors {
    /// The contrast that text of this size needs against its background.
    static let minimumContrast: CGFloat = 4.5

    /// The contrast below which a white label would need a fill too dark to resemble the original color.
    private static let minimumContrastForWhite: CGFloat = 3

    /// The color behind the label, darkened only as much as a white label needs.
    let fill: NSColor

    /// White, or black on a light color.
    let label: NSColor

    /// Chooses colors that follow the appearance in which they are drawn.
    init(_ color: NSColor) {
        fill = NSColor(name: nil) { Self.resolve(color, in: $0).fill }
        label = NSColor(name: nil) { Self.resolve(color, in: $0).label }
    }

    /// Returns the WCAG contrast ratio between two colors, from 1 to 21.
    static func contrast(
        _ first: NSColor,
        _ second: NSColor
    ) -> CGFloat {
        let lighter = max(luminance(first), luminance(second))
        let darker = min(luminance(first), luminance(second))
        return (lighter + 0.05) / (darker + 0.05)
    }

    /// Chooses the colors for one appearance.
    private static func resolve(
        _ color: NSColor,
        in appearance: NSAppearance
    ) -> (fill: NSColor, label: NSColor) {
        var resolved = color
        appearance.performAsCurrentDrawingAppearance {
            resolved = color.usingColorSpace(.sRGB) ?? color
        }
        if contrast(resolved, .white) < minimumContrastForWhite {
            return (resolved, .black)
        }
        while contrast(resolved, .white) < minimumContrast {
            resolved = NSColor(
                srgbRed: resolved.redComponent * 0.99,
                green: resolved.greenComponent * 0.99,
                blue: resolved.blueComponent * 0.99,
                alpha: resolved.alphaComponent
            )
        }
        return (resolved, .white)
    }

    /// Returns a color's WCAG relative luminance.
    private static func luminance(_ color: NSColor) -> CGFloat {
        guard let color = color.usingColorSpace(.sRGB) else { return 0 }
        func linear(_ component: CGFloat) -> CGFloat {
            component <= 0.04045 ? component / 12.92 : pow((component + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(color.redComponent) + 0.7152 * linear(color.greenComponent) + 0.0722 * linear(color.blueComponent)
    }
}
