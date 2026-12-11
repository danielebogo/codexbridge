import SwiftUI

/// The panel's buttons, which look the same whether or not the menu bar app is active.
struct PanelButtonStyle: ButtonStyle {
    /// How much a button stands out.
    enum Prominence {
        /// An ordinary action.
        case standard

        /// The action the panel recommends.
        case primary

        /// An action that interrupts the service.
        case destructive
    }

    /// How much the button stands out.
    var prominence = Prominence.standard

    /// Whether the button takes all the available width.
    var fillsWidth = false

    func makeBody(configuration: Configuration) -> some View {
        Surface(
            configuration: configuration,
            prominence: prominence,
            fillsWidth: fillsWidth
        )
    }

    /// Reads the enabled state, which a button style cannot read itself.
    private struct Surface: View {
        @Environment(\.isEnabled) private var isEnabled

        /// The colors of the recommended action.
        private static let primary = PanelButtonColors(.controlAccentColor)

        /// The colors of an action that interrupts the service.
        private static let destructive = PanelButtonColors(.systemRed)

        /// The button being drawn.
        let configuration: Configuration

        /// How much the button stands out.
        let prominence: Prominence

        /// Whether the button takes all the available width.
        let fillsWidth: Bool

        var body: some View {
            configuration.label
                .fontWeight(.medium)
                .lineLimit(1)
                .foregroundStyle(label)
                .padding(.horizontal, 12)
                .frame(maxWidth: fillsWidth ? .infinity : nil)
                .frame(height: fillsWidth ? 30 : 26)
                .background(fill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .brightness(configuration.isPressed ? 0.08 : 0)
                .opacity(isEnabled ? 1 : 0.45)
                .contentShape(Rectangle())
        }

        /// The color behind the label.
        private var fill: Color {
            switch prominence {
            case .standard: return .primary.opacity(configuration.isPressed ? 0.18 : 0.12)
            case .primary: return Color(nsColor: Self.primary.fill)
            case .destructive: return Color(nsColor: Self.destructive.fill)
            }
        }

        /// The color of the label.
        private var label: Color {
            switch prominence {
            case .standard: return .primary
            case .primary: return Color(nsColor: Self.primary.label)
            case .destructive: return Color(nsColor: Self.destructive.label)
            }
        }
    }
}
