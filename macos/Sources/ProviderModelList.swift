import SwiftUI

/// The models of one provider, each with a switch that shows it in the Codex picker.
struct ProviderModelList: View {
    /// The height of a model's row.
    private static let rowHeight: CGFloat = 36

    /// The rows visible before the list scrolls. The partly visible one shows that it does.
    private static let visibleRows: CGFloat = 8.5

    /// The provider whose models are listed.
    let provider: BridgeProvider.ID

    /// Supplies the models and changes their visibility.
    @ObservedObject var bridge: BridgeController

    /// Follows the pointer over the list.
    let disclosure: ProviderDisclosure

    var body: some View {
        let models = bridge.providers.first { $0.id == provider }?.models ?? []
        VStack(alignment: .leading, spacing: 8) {
            Text("Show in Codex")
                .font(.callout.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.leading, 2)
                .accessibilityAddTraits(.isHeader)
            PanelCard {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(models) { model in
                            row(model)
                                .overlay(alignment: .top) {
                                    if model.id != models.first?.id {
                                        Divider().padding(.leading, PanelLayout.rowInset)
                                    }
                                }
                        }
                    }
                }
                .frame(height: Self.rowHeight * min(CGFloat(models.count), Self.visibleRows))
                .clipShape(RoundedRectangle(cornerRadius: PanelLayout.cardRadius, style: .continuous))
            }
            .disabled(!bridge.canChangeVisibility)
        }
        .padding(12)
        .frame(width: 244)
        .background(PointerArea { isInside in
            if isInside {
                disclosure.pointerEntered(.list)
            } else {
                disclosure.pointerExited(.list)
            }
        })
    }

    /// A model and its switch.
    private func row(_ model: BridgeModel) -> some View {
        Toggle(isOn: Binding(
            get: { bridge.isVisible(model) },
            set: { bridge.setVisibility($0, of: model) }
        )) {
            Text(model.name)
                .font(.system(size: 13.5, weight: .medium))
                .lineLimit(1)
                .padding(.leading, PanelLayout.rowInset)
                .frame(height: Self.rowHeight)
        }
        .toggleStyle(PanelSwitchStyle())
        .padding(.trailing, PanelLayout.rowInset)
    }
}
