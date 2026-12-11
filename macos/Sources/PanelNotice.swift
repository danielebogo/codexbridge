import SwiftUI

/// A message with an icon and the action that resolves it.
struct PanelNotice<Action: View>: View {
    /// The icon's SF Symbol.
    let symbol: String

    /// The icon's color.
    let tint: Color

    /// What needs attention.
    let title: String

    /// What the action does, when that is not obvious.
    var message: String?

    /// The button that resolves the notice.
    @ViewBuilder let action: Action

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Image(systemName: symbol)
                    .font(.system(size: 15))
                    .foregroundStyle(tint)
                    .frame(width: 20)
                    .accessibilityHidden(true)
                Text(title)
                    .fontWeight(message == nil ? .regular : .semibold)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                action.fixedSize()
            }
            if let message {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 30)
            }
        }
        .padding(.horizontal, PanelLayout.rowInset)
        .padding(.vertical, 9)
    }
}
