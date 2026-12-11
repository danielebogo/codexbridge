import AppKit
import SwiftUI

/// Presents content in a window beside the view it is placed behind, like a submenu.
///
/// A popover would add an arrow and dismiss itself, which does not suit a list that follows the pointer.
struct SidePanel<Content: View>: NSViewRepresentable {
    /// Whether the content is shown.
    let isPresented: Bool

    /// Whether the content receives keyboard input.
    let takesFocus: Bool

    /// The distance from the view to the edges of the window that contains it.
    let inset: CGFloat

    /// Runs when the user presses Escape in the content.
    let onCancel: () -> Void

    /// The content, which the side panel places on a rounded background.
    @ViewBuilder let content: Content

    func makeNSView(context: Context) -> SidePanelAnchor {
        SidePanelAnchor()
    }

    func updateNSView(_ anchor: SidePanelAnchor, context: Context) {
        anchor.inset = inset
        anchor.takesFocus = takesFocus
        anchor.onCancel = onCancel
        anchor.present(isPresented ? AnyView(surface) : nil)
    }

    /// The content on a background like the popover's.
    private var surface: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return content
            .background(Color(nsColor: .windowBackgroundColor), in: shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(0.16)))
    }

    static func dismantleNSView(_ anchor: SidePanelAnchor, coordinator: ()) {
        anchor.present(nil)
        anchor.closePanel()
    }
}
