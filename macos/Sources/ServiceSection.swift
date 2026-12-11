import AppKit
import SwiftUI

/// Details of the bridge service and the actions that apply to its installation.
struct ServiceSection: View {
    /// Supplies the service state and runs the actions.
    @ObservedObject var bridge: BridgeController

    /// Remembers whether Stop is waiting for confirmation.
    @ObservedObject var panel: BridgePanel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !details.isEmpty {
                PanelCard {
                    ForEach(details, id: \.label) { detail in
                        VStack(spacing: 0) {
                            if detail.label != details.first?.label {
                                Divider().padding(.leading, PanelLayout.rowInset)
                            }
                            row(detail)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                actions
                if let caption {
                    Text(caption)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 2)
                }
            }
            .disabled(bridge.operation != nil)
        }
    }

    /// A fact about the running service.
    private struct Detail {
        /// What the value describes.
        let label: String

        /// The value, which the user can select.
        let value: String

        /// Whether to offer a button that copies the value.
        var isCopyable = false
    }

    /// The facts the status script reported.
    private var details: [Detail] {
        guard let snapshot = bridge.snapshot else { return [] }
        let port = bridge.installation == .missing ? nil : snapshot.port
        return [
            port.map { Detail(label: "Port", value: String($0), isCopyable: true) },
            snapshot.pid.map { Detail(label: "Process", value: String($0)) },
            snapshot.revision.map { Detail(label: "Revision", value: String($0.prefix(8))) },
        ].compactMap { $0 }
    }

    /// Displays one fact.
    private func row(_ detail: Detail) -> some View {
        HStack(spacing: 7) {
            Text(detail.label).foregroundStyle(.secondary)
            Spacer()
            Text(detail.value).monospacedDigit().textSelection(.enabled)
            if detail.isCopyable {
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(detail.value, forType: .string)
                } label: {
                    Image(systemName: "square.on.square")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Copy \(detail.label)")
                .accessibilityLabel("Copy \(detail.label)")
            }
        }
        .padding(.horizontal, PanelLayout.rowInset)
        .frame(height: 34)
    }

    /// The actions for the current installation.
    @ViewBuilder private var actions: some View {
        switch bridge.installation {
        case .missing:
            primary("Install Bridge") { await bridge.installOrMigrate() }
                .disabled(!bridge.inApplications)
        case .previous where bridge.stoppedByUser:
            primary("Start Bridge") { await bridge.start() }
        case .previous:
            primary("Migrate Existing Bridge") { await bridge.installOrMigrate() }
                .disabled(!bridge.inApplications)
        case .bundled where panel.confirmingStop:
            HStack(spacing: 8) {
                Button("Stop Bridge", role: .destructive) {
                    panel.confirmingStop = false
                    Task { await bridge.stop() }
                }
                .buttonStyle(PanelButtonStyle(prominence: .destructive, fillsWidth: true))
                Button("Cancel") { panel.confirmingStop = false }
                    .buttonStyle(PanelButtonStyle(fillsWidth: true))
            }
        case .bundled:
            serviceControls
        }
    }

    /// Start, restart and stop actions. An intentional stop leaves only Start Bridge.
    private var serviceControls: some View {
        let stopped = bridge.snapshot?.state == "stopped"
        return HStack(spacing: 8) {
            if stopped || bridge.stoppedByUser {
                primary("Start Bridge") { await bridge.start() }
            } else {
                Button { Task { await bridge.restart() } } label: {
                    Label("Restart", systemImage: "arrow.triangle.2.circlepath")
                }
                .buttonStyle(PanelButtonStyle(fillsWidth: true))
            }
            if !(stopped && bridge.stoppedByUser) {
                Button { panel.confirmingStop = true } label: {
                    Label("Stop", systemImage: "stop.fill")
                }
                .buttonStyle(PanelButtonStyle(fillsWidth: true))
            }
        }
    }

    /// The recommended action.
    private func primary(
        _ title: String,
        action: @escaping () async -> Void
    ) -> some View {
        Button(title) { Task { await action() } }
            .buttonStyle(PanelButtonStyle(prominence: .primary, fillsWidth: true))
    }

    /// What to know before using the actions.
    private var caption: String? {
        let managing = bridge.installation == .bundled
        if managing && panel.confirmingStop {
            return "Stopping can interrupt active turns. Models in Codex, including GPT, stay unavailable until you start the bridge again."
        }
        if bridge.installation == .previous && bridge.stoppedByUser {
            return "Start the bridge to migrate it to this app."
        }
        if !managing && !bridge.inApplications {
            return "Move Codex Bridge to Applications to set up the service."
        }
        if bridge.installation == .missing || bridge.stoppedByUser { return nil }
        return managing
            ? "Finish active Codex turns before restarting."
            : "Finish active Codex turns before migrating the bridge."
    }
}
