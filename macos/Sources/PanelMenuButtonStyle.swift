import SwiftUI

/// A full-width row that highlights under the pointer, like a menu command.
struct PanelMenuButtonStyle: ButtonStyle {
    /// Draws the button as a row that follows the pointer.
    func makeBody(configuration: Configuration) -> some View {
        Row(configuration: configuration)
    }

    /// Follows the pointer, which a button style cannot do itself.
    private struct Row: View {
        /// Whether the button can be used, which dims the row when it cannot.
        @Environment(\.isEnabled) private var isEnabled

        /// Whether the pointer is over the row.
        @State private var isHovered = false

        /// The button being drawn.
        let configuration: Configuration

        var body: some View {
            configuration.label
                .padding(.horizontal, PanelLayout.inset - 6)
                .frame(height: 28)
                .background(
                    Color.primary.opacity(isEnabled && (isHovered || configuration.isPressed) ? 0.1 : 0),
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
                .opacity(isEnabled ? 1 : 0.45)
                .contentShape(Rectangle())
                .onHover { isHovered = $0 }
        }
    }
}
