import SwiftUI

/// Groups controls on a raised surface outside a form.
struct CardBackground: ViewModifier {
    /// Places the content on a rounded surface with a hairline border.
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        content
            .background(Color(nsColor: .controlBackgroundColor), in: shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
    }
}
