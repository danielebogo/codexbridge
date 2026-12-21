import AppKit
import SwiftUI

/// The four facts about the service worth seeing at a glance.
struct ServiceTiles: View {
    /// Supplies the facts.
    @ObservedObject var bridge: BridgeController

    /// New models the user has not added.
    let newModels: Int

    var body: some View {
        PanelCard {
            row {
                tile("Port", symbol: "network") {
                    value(port ?? "—", isDimmed: !isRunning)
                    if isRunning, let port { copyButton(port) }
                }
            } trailing: {
                tile("Uptime", symbol: "clock") {
                    value(uptime ?? "—", isDimmed: uptime == nil)
                }
            }
            Divider()
            row {
                tile("Providers", symbol: "puzzlepiece.extension") {
                    if isRunning {
                        value("\(activeConnections)")
                        unit("of \(bridge.connections.count) active")
                    } else {
                        value("\(bridge.connections.count)")
                        unit("configured")
                    }
                }
            } trailing: {
                tile("Models", symbol: "square.stack.3d.up") {
                    value("\(bridge.visibleModelCount)")
                    unit(modelsUnit)
                    if isRunning && newModels > 0 {
                        Spacer(minLength: 0)
                        StatusChip(text: "+\(newModels) new", tint: .purple)
                    }
                }
            }
        }
    }

    /// Whether the bridge is answering.
    private var isRunning: Bool { bridge.status.kind == .running }

    /// The configured port, or nil before the first installation.
    private var port: String? {
        bridge.installation == .missing ? nil : bridge.snapshot?.port.map { String($0) }
    }

    /// How long the bridge has been answering.
    private var uptime: String? {
        isRunning ? bridge.snapshot?.uptimeSeconds.map(Uptime.text) : nil
    }

    /// Connections with at least one model in the picker.
    private var activeConnections: Int {
        bridge.connections.filter { bridge.models(of: $0).contains(where: bridge.isVisible) }.count
    }

    /// Whether Codex can use the models now.
    private var modelsUnit: String {
        switch bridge.status.kind {
        case .running: return "active"
        case .stopped, .notRunning, .setupRequired: return "configured"
        case .notResponding, .unavailable, .checking: return "unavailable"
        }
    }

    /// Two tiles of equal width.
    private func row(
        @ViewBuilder leading: () -> some View,
        @ViewBuilder trailing: () -> some View
    ) -> some View {
        HStack(spacing: 0) {
            leading()
            Divider()
            trailing()
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// A fact with its name above it.
    private func tile(
        _ name: String,
        symbol: String,
        @ViewBuilder content: () -> some View
    ) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Label(name, systemImage: symbol).font(.caption).foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 5) { content() }.frame(height: 20)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, PanelLayout.rowInset)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
    }

    /// The figure itself.
    private func value(
        _ text: String,
        isDimmed: Bool = false
    ) -> some View {
        Text(text)
            .font(.system(size: 14.5, weight: .semibold).monospacedDigit())
            .foregroundStyle(isDimmed ? .tertiary : .primary)
    }

    /// What the figure counts.
    private func unit(_ text: String) -> some View {
        Text(text).font(.callout).foregroundStyle(.secondary)
    }

    /// Copies the port, for tools configured by hand.
    private func copyButton(_ port: String) -> some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(port, forType: .string)
        } label: {
            Image(systemName: "square.on.square")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Copy Port")
        .accessibilityLabel("Copy Port")
    }
}
