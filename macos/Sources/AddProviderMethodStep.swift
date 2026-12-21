import SwiftUI

/// Explains the ways to reach models. Only the command-line tools can be connected so far.
struct AddProviderMethodStep: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("How should Codex Bridge reach the models?").foregroundStyle(.secondary)
            method(
                "Command-line tool",
                symbol: "terminal",
                detail: "Use a CLI you’re already signed in to. Runs on your subscription, without an API key.",
                isAvailable: true
            )
            // TODO: [#5] Make these selectable once API keys can be stored in the Keychain.
            method(
                "Direct API",
                symbol: "key.fill",
                detail: "Connect with an API key. Billed per token by the provider.",
                isAvailable: false
            )
            method(
                "OpenRouter",
                symbol: "arrow.triangle.branch",
                detail: "One key for models from many providers. Billed from your OpenRouter credit.",
                isAvailable: false
            )
        }
    }

    /// A way to reach models, selected when it is available.
    private func method(
        _ title: String,
        symbol: String,
        detail: String,
        isAvailable: Bool
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: isAvailable ? "largecircle.fill.circle" : "circle")
                .foregroundStyle(isAvailable ? Color.accentColor : .secondary)
                .accessibilityHidden(true)
            Image(systemName: symbol)
                .font(.system(size: 15))
                .foregroundStyle(isAvailable ? Color.accentColor : .secondary)
                .frame(width: 32, height: 32)
                .background((isAvailable ? Color.accentColor : .secondary).opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)
            SettingsRowLabel(
                title: title,
                detail: detail
            )
            Spacer()
            if !isAvailable { StatusChip(text: "Not available yet") }
        }
        .padding(14)
        .background(Color(nsColor: .controlBackgroundColor), in: shape)
        .overlay(shape.strokeBorder(isAvailable ? Color.accentColor : .primary.opacity(0.1), lineWidth: isAvailable ? 2 : 0.5))
        .opacity(isAvailable ? 1 : 0.6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isAvailable ? .isSelected : [])
    }
}
