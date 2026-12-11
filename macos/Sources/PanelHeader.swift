import AppKit
import SwiftUI

/// Identifies the app and summarizes the state of the service.
struct PanelHeader: View {
    /// Loads the packaged artwork directly so Icon Services cannot reframe the panel icon.
    private static let appIcon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns")
        .flatMap { NSImage(contentsOf: $0) }
        ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)

    /// Supplies the status and the version.
    @ObservedObject var bridge: BridgeController

    var body: some View {
        HStack(spacing: 11) {
            Image(nsImage: Self.appIcon)
                .resizable()
                .scaledToFit()
                // The bundled macOS icon includes an inset around the tile.
                .frame(width: 50, height: 50)
                .frame(width: 40, height: 40)
                .clipped()
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Codex Bridge").font(.system(size: 14.5, weight: .semibold))
                    Text(bridge.version).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
                HStack(spacing: 6) {
                    Circle()
                        .fill(isRunning ? Color.green : Color.secondary.opacity(0.55))
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                    status
                }
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 8)
            refreshButton
        }
    }

    /// Whether the bridge is answering.
    private var isRunning: Bool { bridge.snapshot?.state == "running" }

    /// The change in progress or the state of the service.
    @ViewBuilder private var status: some View {
        if let change = bridge.change {
            Text("\(change)…").font(.callout).foregroundStyle(.secondary)
        } else {
            HStack(spacing: 4) {
                Text(statusLabel).font(.callout.weight(.medium))
                if isRunning, let uptime = bridge.snapshot?.uptimeSeconds {
                    Text("for \(duration(uptime))").font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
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

    private var statusLabel: String {
        switch bridge.snapshot?.state {
        case "running": return "Running"
        case "stopped":
            if bridge.installation == .missing { return "Setup required" }
            return bridge.stoppedByUser ? "Stopped" : "Not running"
        case "unverified": return "Not responding"
        default: return bridge.operation == nil ? "Status unavailable" : "Checking"
        }
    }

    /// Describes how long the service has been running.
    private func duration(_ seconds: Int) -> String {
        let format = DateComponentsFormatter()
        format.allowedUnits = [.day, .hour, .minute, .second]
        format.unitsStyle = .abbreviated
        format.maximumUnitCount = 2
        return format.string(from: TimeInterval(seconds)) ?? "\(seconds)s"
    }
}
