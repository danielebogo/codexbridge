import SwiftUI

/// A provider whose models open in a list beside the panel.
struct ProviderRow: View {
    /// The provider and its models.
    let provider: BridgeProvider

    /// Supplies model visibility.
    @ObservedObject var bridge: BridgeController

    /// Decides whether the list is open.
    @ObservedObject var disclosure: ProviderDisclosure

    var body: some View {
        Button { disclosure.select(provider.id) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(provider.name).font(.system(size: 13.5, weight: .medium))
                    Text(summary).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(isOpen ? Color.primary : .secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, PanelLayout.rowInset - 4)
            .frame(height: 42)
            .background(
                Color.primary.opacity(isOpen ? 0.13 : 0),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .padding(4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(provider.name)
        .accessibilityValue(summary)
        .accessibilityHint("Opens the list of models")
        .background(PointerArea { isInside in
            if isInside {
                disclosure.pointerEntered(.row(provider.id))
            } else {
                disclosure.pointerExited(.row(provider.id))
            }
        })
        .background(SidePanel(
            isPresented: isOpen,
            takesFocus: disclosure.isPinned,
            inset: PanelLayout.inset,
            onCancel: disclosure.close
        ) {
            ProviderModelList(
                provider: provider.id,
                bridge: bridge,
                disclosure: disclosure
            )
        })
    }

    /// Whether the provider's list is open.
    private var isOpen: Bool { disclosure.openProvider == provider.id }

    /// How many of the provider's models the picker shows.
    private var summary: String {
        "\(provider.models.filter(bridge.isVisible).count) of \(provider.models.count) shown"
    }
}
