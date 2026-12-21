import SwiftUI

/// A short fact in a rounded, tinted label.
struct StatusChip: View {
    /// The fact.
    let text: String

    /// The color that groups similar facts.
    var tint = Color.secondary

    var body: some View {
        Text(text)
            .font(.caption.weight(.medium))
            .foregroundStyle(tint)
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(tint.opacity(0.15), in: Capsule())
            .fixedSize()
    }
}
