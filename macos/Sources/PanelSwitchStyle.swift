import SwiftUI

/// A switch that keeps its color while the menu bar app is inactive, when the system switch turns gray.
struct PanelSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Row(configuration: configuration)
    }

    /// Reads the enabled state, which a toggle style cannot read itself.
    private struct Row: View {
        @Environment(\.isEnabled) private var isEnabled

        /// The toggle being drawn.
        let configuration: Configuration

        var body: some View {
            Button { configuration.isOn.toggle() } label: {
                HStack(spacing: 8) {
                    configuration.label
                    Spacer(minLength: 0)
                    Capsule()
                        .fill(configuration.isOn ? Color.accentColor : .primary.opacity(0.2))
                        .frame(width: 36, height: 20)
                        .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                            Capsule()
                                .fill(.white)
                                .shadow(color: .black.opacity(0.25), radius: 1, y: 0.5)
                                .frame(width: 21, height: 16)
                                .padding(2)
                        }
                        .animation(.easeOut(duration: 0.15), value: configuration.isOn)
                }
                .opacity(isEnabled ? 1 : 0.45)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityRepresentation {
                Toggle(isOn: configuration.$isOn) { configuration.label }
            }
        }
    }
}
