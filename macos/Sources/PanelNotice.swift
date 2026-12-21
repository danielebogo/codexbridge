import SwiftUI

/// Something that needs attention, tinted by its urgency.
struct PanelNotice<Content: View>: View {
    /// The icon's SF Symbol.
    let symbol: String

    /// The color of the icon and of the background.
    let tint: Color

    /// What needs attention.
    let title: String

    /// What it means for the user.
    let message: String?

    /// Details and the actions that resolve the notice.
    @ViewBuilder let content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PanelLayout.cardRadius, style: .continuous)
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol)
                .font(.system(size: 15))
                .foregroundStyle(tint)
                .frame(width: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 13, weight: .semibold))
                if let message {
                    Text(message).font(.callout).foregroundStyle(.secondary)
                }
                content.padding(.top, 4)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, PanelLayout.rowInset)
        .padding(.vertical, 11)
        .background(tint.opacity(0.12), in: shape)
        .overlay(shape.strokeBorder(tint.opacity(0.35), lineWidth: 0.5))
    }
}
