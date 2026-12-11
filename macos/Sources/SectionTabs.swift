import SwiftUI

/// Switches between the panel's sections, with the keyboard and accessibility behavior of a segmented control.
struct SectionTabs: View {
    /// The visible section.
    @Binding var section: BridgeSection

    /// Models shown in the picker, or nil when none is configured.
    let shownModels: Int?

    /// New models the user has not added.
    let newModels: Int

    /// Whether arrow keys switch sections.
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: 2) {
            ForEach(BridgeSection.allCases, id: \.self) { tab in
                Button { section = tab } label: { label(tab) }
                    .buttonStyle(.plain)
                    // The tabs are a single stop for the Tab key.
                    .focusable(false)
            }
        }
        .padding(2)
        .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay {
            if isFocused {
                RoundedRectangle(cornerRadius: 10.5, style: .continuous)
                    .stroke(Color(nsColor: .keyboardFocusIndicatorColor), lineWidth: 3)
                    .padding(-1.5)
            }
        }
        .keyboardFocusable()
        .focused($isFocused)
        .onMoveCommand(perform: move)
        .accessibilityRepresentation {
            Picker("Section", selection: $section) {
                ForEach(BridgeSection.allCases, id: \.self) { tab in
                    Text(title(tab)).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        }
    }

    /// Draws one section's name, highlighted while the section is visible.
    private func label(_ tab: BridgeSection) -> some View {
        HStack(spacing: 5) {
            Text(tab.rawValue).fontWeight(tab == section ? .semibold : .regular)
            if tab == .models, let badge {
                Text(badge).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 26)
        .background(
            Color.primary.opacity(tab == section ? 0.18 : 0),
            in: RoundedRectangle(cornerRadius: 7.5, style: .continuous)
        )
        .contentShape(Rectangle())
    }

    /// Selects the section an arrow key points at.
    private func move(_ direction: MoveCommandDirection) {
        switch direction {
        case .left: section = section.previous
        case .right: section = section.next
        default: break
        }
    }

    /// A section's name followed by its badge.
    private func title(_ tab: BridgeSection) -> String {
        [tab.rawValue, tab == .models ? badge : nil].compactMap { $0 }.joined(separator: ", ")
    }

    /// New models take precedence over the number shown.
    private var badge: String? {
        newModels > 0 ? "\(newModels) new" : shownModels.map(String.init)
    }
}

private extension View {
    /// Takes part in keyboard navigation like a standard control, which a click does not focus.
    ///
    /// Before macOS 14, views could only be focused this way.
    @ViewBuilder func keyboardFocusable() -> some View {
        if #available(macOS 14, *) {
            focusable(interactions: .activate).focusEffectDisabled()
        } else {
            focusable()
        }
    }
}
