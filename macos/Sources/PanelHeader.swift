import SwiftUI

/// Identifies the app and summarizes the state of the service.
struct PanelHeader: View {
    /// Supplies the status and the version.
    @ObservedObject var bridge: BridgeController

    var body: some View {
        HStack(spacing: 11) {
            AppIconImage(size: 34)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Codex Bridge").font(.system(size: 14.5, weight: .semibold))
                    Text(bridge.version).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
                HStack(spacing: 6) {
                    ServiceStatusDot(kind: bridge.status.kind)
                    if let change = bridge.change {
                        Text("\(change)…").foregroundStyle(.secondary)
                    } else {
                        Text(bridge.status.label).fontWeight(.medium)
                    }
                }
                .font(.callout)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 8)
            refreshButton
        }
    }

    /// Reads the status again, and shows that an operation is in progress.
    private var refreshButton: some View {
        Button { Task { await bridge.refresh() } } label: {
            ZStack {
                Circle().fill(Color.primary.opacity(0.08))
                if bridge.operation == nil {
                    Image(systemName: "arrow.clockwise").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
                } else {
                    ProgressView().controlSize(.small).scaleEffect(0.8)
                }
            }
            .frame(width: 28, height: 28)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut("r")
        .disabled(bridge.operation != nil)
        .help("Refresh")
        .accessibilityLabel("Refresh")
    }
}
