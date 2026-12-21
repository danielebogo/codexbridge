import SwiftUI

/// Announces models that providers added, which stay out of Codex until the user adds them.
struct NewModelsNotice: View {
    /// The height of a model's row.
    private static let rowHeight: CGFloat = 26

    /// The rows visible before the list scrolls. The partly visible one shows that it does.
    private static let visibleRows: CGFloat = 3.5

    /// Names the account that offers each model.
    @ObservedObject var bridge: BridgeController

    /// The new models, in the order they were discovered.
    let models: [DiscoveredModel]

    /// Opens the new models in Settings.
    let review: () -> Void

    /// Hides the new models without adding them.
    let dismiss: () -> Void

    var body: some View {
        PanelNotice(
            symbol: "sparkles",
            tint: .purple,
            title: models.count == 1 ? "1 new model available" : "\(models.count) new models available",
            message: "Found on providers you already use. They stay out of Codex until you add them."
        ) {
            VStack(alignment: .leading, spacing: 8) {
                // A large catalog must not push the panel's actions off screen.
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(models, id: \.id) { row($0) }
                    }
                }
                .frame(height: Self.rowHeight * min(CGFloat(models.count), Self.visibleRows))
                HStack {
                    Button("Review in Settings…", action: review)
                        .buttonStyle(PanelButtonStyle(prominence: .primary))
                    Spacer()
                    Button("Dismiss", action: dismiss)
                        .buttonStyle(.borderless)
                }
            }
        }
    }

    /// A model and the account that offers it.
    private func row(_ model: DiscoveredModel) -> some View {
        HStack(spacing: 7) {
            ProviderLogo(
                provider: model.id.provider,
                size: 18
            )
            Text(model.name).fontWeight(.medium).layoutPriority(1)
            Text(bridge.accountName(of: model.id)).foregroundStyle(.secondary)
        }
        .font(.callout)
        .lineLimit(1)
        .frame(height: Self.rowHeight)
        .accessibilityElement(children: .combine)
    }
}
