import SwiftUI

/// Chooses how Codex Bridge reaches the models: a command-line tool, an API key, or OpenRouter.
struct AddProviderMethodStep: View {
    /// Holds the choice.
    @ObservedObject var flow: AddProviderFlow

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("How should Codex Bridge reach the models?").foregroundStyle(.secondary)
            method(
                .cli,
                title: "Command-line tool",
                symbol: "terminal",
                detail: "Use a CLI you’re already signed in to. Runs on your subscription, without an API key."
            )
            method(
                .nim,
                title: "Direct API",
                symbol: "key.fill",
                detail: "Connect NVIDIA NIM or another OpenAI-compatible API with a key. Billed by the provider."
            )
            method(
                .openRouter,
                title: "OpenRouter",
                symbol: "arrow.triangle.branch",
                detail: "One key for models from many providers. Billed from your OpenRouter credit."
            )
        }
        .disabled(flow.isBusy)
    }

    /// A way to reach models, which becomes the choice when clicked.
    ///
    /// The direct APIs share one card. Clicking it keeps the one already chosen in the next step.
    private func method(
        _ method: AddProviderFlow.Method,
        title: String,
        symbol: String,
        detail: String
    ) -> some View {
        let isSelected = flow.method == method || (method.isDirectApi && flow.method.isDirectApi)
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Button {
            if !isSelected { Task { await flow.choose(method: method) } }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                    .accessibilityHidden(true)
                Image(systemName: symbol)
                    .font(.system(size: 15))
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                    .frame(width: 32, height: 32)
                    .background((isSelected ? Color.accentColor : .secondary).opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .accessibilityHidden(true)
                SettingsRowLabel(
                    title: title,
                    detail: detail
                )
                Spacer()
            }
            .padding(14)
            .background(Color(nsColor: .controlBackgroundColor), in: shape)
            .overlay(shape.strokeBorder(isSelected ? Color.accentColor : .primary.opacity(0.1), lineWidth: isSelected ? 2 : 0.5))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
