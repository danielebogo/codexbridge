import AppKit
import SwiftUI

/// Actions that concern the app rather than the service.
struct PanelFooter: View {
    /// Opens the log.
    @ObservedObject var bridge: BridgeController

    /// Checks for updates.
    @ObservedObject var updates: BridgeUpdates

    var body: some View {
        HStack(spacing: 18) {
            // Stays available with an offer, whose package may be published after its release.
            Button(updates.busy ? "Checking for Updates…" : "Check for Updates…") {
                Task { await updates.check(.manual) }
            }
            .disabled(updates.busy)
            Spacer()
            Button("Log") { bridge.openLog() }
            Button("Quit") { NSApplication.shared.terminate(nil) }
                .keyboardShortcut("q")
        }
        .buttonStyle(.borderless)
        .disabled(bridge.operation != nil)
        .padding(.horizontal, PanelLayout.inset + 2)
        .frame(height: 40)
    }
}
