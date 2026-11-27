import AppKit
import SwiftUI

/// Presents the bridge controls from a status item and keeps them open during actions.
@MainActor
final class BridgeMenuBar: NSObject, NSApplicationDelegate {
    /// Shares service state between each opening of the popover.
    private let bridge = BridgeController()

    /// Retains the updater across openings of the popover.
    private let updates = BridgeUpdates()

    /// Retains the icon and its click target for the lifetime of the app.
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

    /// Stays open through button actions and focus changes.
    private let popover = NSPopover()

    /// Configures the menu bar item and loads its SwiftUI content.
    func applicationDidFinishLaunching(_ notification: Notification) {
        popover.behavior = .applicationDefined
        popover.contentViewController = NSHostingController(rootView: BridgeMenuView(bridge: bridge, updates: updates))

        guard let button = statusItem.button else { return }
        button.image = NSImage(
            systemSymbolName: "arrow.left.arrow.right.circle",
            accessibilityDescription: "Codex Bridge"
        )
        button.setAccessibilityLabel("Codex Bridge")
        button.toolTip = "Codex Bridge"
        button.target = self
        button.action = #selector(togglePopover)
        if updates.takeBridgeRestartRequest() {
            Task {
                await bridge.refresh()
                await bridge.restart()
            }
        }
    }

    /// Toggles the popover and refreshes service state whenever it opens.
    @objc private func togglePopover() {
        if popover.isShown {
            popover.performClose(nil)
            return
        }
        guard let button = statusItem.button else { return }
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        Task { await bridge.refresh() }
    }
}
