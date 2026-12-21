import SwiftUI

/// The panel's actions for the current state of the service. Stop asks for confirmation in place.
struct ServiceControls: View {
    /// Supplies the state and runs the actions.
    @ObservedObject var bridge: BridgeController

    /// Remembers whether Stop is waiting for confirmation.
    @ObservedObject var panel: BridgePanel

    var body: some View {
        let status = bridge.status
        Group {
            if panel.confirmingStop && status.actions.contains(.stop) {
                confirmation
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        ForEach(status.actions, id: \.self) { action in
                            button(
                                action,
                                isRecommended: action == status.actions.first && !(action == .restart && status.kind == .running)
                            )
                        }
                    }
                    if let caption = status.caption {
                        Text(caption)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.leading, 2)
                    }
                }
            }
        }
        .disabled(bridge.operation != nil)
    }

    /// Explains what stopping does before it happens.
    private var confirmation: some View {
        PanelNotice(
            symbol: "exclamationmark.triangle.fill",
            tint: .orange,
            title: "Stop Codex Bridge?",
            message: "\(ServiceStatus.stopConsequence(activeTurns: bridge.snapshot?.activeTurns))\n\(ServiceStatus.stopDuration)"
        ) {
            HStack(spacing: 8) {
                Button("Cancel") { panel.confirmingStop = false }
                    .buttonStyle(PanelButtonStyle(fillsWidth: true))
                    .keyboardShortcut(.cancelAction)
                Button("Stop Bridge", role: .destructive) {
                    panel.confirmingStop = false
                    Task { await bridge.stop() }
                }
                .buttonStyle(PanelButtonStyle(prominence: .destructive, fillsWidth: true))
            }
        }
    }

    /// One action.
    private func button(
        _ action: ServiceStatus.Action,
        isRecommended: Bool
    ) -> some View {
        Button {
            if action == .stop {
                panel.confirmingStop = true
            } else {
                Task { await bridge.perform(action) }
            }
        } label: {
            Label(action.title, systemImage: action.symbol)
        }
        .buttonStyle(PanelButtonStyle(
            prominence: isRecommended ? .primary : .standard,
            fillsWidth: true
        ))
        .disabled(action.needsApplicationsFolder && !bridge.inApplications)
    }
}
