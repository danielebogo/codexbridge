import AppKit
import Testing

// Failure modes:
// - A white label on a light accent color
// - Colors resolved for an appearance other than the one drawn
// - An ordinary accent color that loses its white label
struct PanelButtonColorsTests {
    /// Every accent color the user can choose, and the color of destructive actions.
    private let colors: [NSColor] = [
        .controlAccentColor, .systemBlue, .systemPurple, .systemPink, .systemRed,
        .systemOrange, .systemYellow, .systemGreen, .systemGray,
    ]

    /// Light and dark, with and without increased contrast.
    private static let appearances: [NSAppearance.Name] = [
        .aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua,
    ]

    /// Returns a color as drawn in an appearance.
    private func drawn(
        _ color: NSColor,
        in name: NSAppearance.Name
    ) throws -> NSColor {
        let appearance = try #require(NSAppearance(named: name))
        var drawn: NSColor?
        appearance.performAsCurrentDrawingAppearance { drawn = color.usingColorSpace(.sRGB) }
        return try #require(drawn)
    }

    @Test func test_contrast_knownColors_matchesTheStandard() {
        #expect(abs(PanelButtonColors.contrast(.black, .white) - 21) < 0.01)
        #expect(abs(PanelButtonColors.contrast(NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1), .white) - 3.998) < 0.01)
    }

    @Test(arguments: appearances)
    func test_colors_anySystemColor_keepTheLabelReadable(appearance: NSAppearance.Name) throws {
        for color in colors {
            let colors = PanelButtonColors(color)

            let contrast = PanelButtonColors.contrast(
                try drawn(colors.fill, in: appearance),
                try drawn(colors.label, in: appearance)
            )

            #expect(contrast >= PanelButtonColors.minimumContrast, "\(color)")
        }
    }

    @Test(arguments: [NSAppearance.Name.aqua, .darkAqua])
    func test_colors_lightColor_keepsItsFillAndTakesABlackLabel(appearance: NSAppearance.Name) throws {
        for color in [NSColor.systemYellow, .systemOrange, .systemGreen] {
            let colors = PanelButtonColors(color)

            #expect(try drawn(colors.fill, in: appearance) == drawn(color, in: appearance))
            #expect(try drawn(colors.label, in: appearance) == drawn(.black, in: appearance))
        }
    }

    @Test(arguments: [NSAppearance.Name.aqua, .darkAqua])
    func test_colors_blueAndRed_keepAWhiteLabel(appearance: NSAppearance.Name) throws {
        for color in [NSColor.systemBlue, .systemRed] {
            #expect(try drawn(PanelButtonColors(color).label, in: appearance) == drawn(.white, in: appearance))
        }
    }
}
