import SwiftUI

/// Groups related rows on a raised surface.
struct PanelCard<Content: View>: View {
    /// The rows, which supply their own insets.
    @ViewBuilder let content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PanelLayout.cardRadius, style: .continuous)
        VStack(spacing: 0) { content }
            .background(Color.primary.opacity(0.055), in: shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(0.06)))
    }
}
