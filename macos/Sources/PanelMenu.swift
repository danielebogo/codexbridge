import AppKit
import SwiftUI

/// The panel's commands that concern the app rather than the service.
struct PanelMenu: View {
    /// Opens the log.
    @ObservedObject var bridge: BridgeController

    /// Checks for updates.
    @ObservedObject var updates: BridgeUpdates

    /// Opens the Settings window.
    let openSettings: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            row("Settings…", symbol: "gearshape", shortcut: "⌘,", action: openSettings)
                .keyboardShortcut(",")
            row("View Logs", symbol: "doc.text", shortcut: "⌥⌘L") { bridge.openLog() }
                .keyboardShortcut("l", modifiers: [.command, .option])
            // Stays available with an offer, whose package may be published after its release.
            row(
                updates.busy ? "Checking for Updates…" : "Check for Updates…",
                symbol: "arrow.triangle.2.circlepath"
            ) {
                Task { await updates.check(.manual) }
            }
            .disabled(updates.busy)
            Divider().padding(.horizontal, PanelLayout.inset - 6).padding(.vertical, 4)
            row("Quit Codex Bridge", symbol: "power", shortcut: "⌘Q") { NSApplication.shared.terminate(nil) }
                .keyboardShortcut("q")
                .disabled(bridge.change != nil)
        }
        .buttonStyle(PanelMenuButtonStyle())
        .padding(6)
    }

    /// A command and its shortcut.
    private func row(
        _ title: String,
        symbol: String,
        shortcut: String? = nil,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 18)
                Text(title)
                Spacer()
                if let shortcut {
                    Text(shortcut).foregroundStyle(.tertiary).accessibilityHidden(true)
                }
            }
        }
    }
}
