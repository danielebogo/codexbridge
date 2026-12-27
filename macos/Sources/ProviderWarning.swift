import SwiftUI

/// Says what a provider could do outside Codex's approvals, before the user connects it.
struct ProviderWarning: View {
    /// The risk, in a few words.
    let title: String

    /// What the bridge does about it and what it cannot do.
    let detail: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 16))
                .foregroundStyle(.orange)
                .accessibilityLabel("Warning")
            VStack(alignment: .leading, spacing: 4) {
                Text(title).fontWeight(.medium)
                Text(detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(Color.orange.opacity(0.1), in: shape)
        .overlay(shape.strokeBorder(Color.orange.opacity(0.35), lineWidth: 0.5))
        .accessibilityElement(children: .combine)
    }
}
