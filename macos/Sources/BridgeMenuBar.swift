import AppKit
import SwiftUI

/// Presents the bridge controls from a status item and keeps them open during actions.
@MainActor
final class BridgeMenuBar: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    /// Shares service state between each opening of the popover.
    private let bridge = BridgeController()

    /// Retains the updater across openings of the popover.
    private let updates = BridgeUpdates()

    /// Retains the icon and its click target for the lifetime of the app.
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

    /// Stays open through button actions and focus changes.
    private let popover = NSPopover()

    /// Observes clicks while the panel is open or a forwarded button action is pending.
    private var clickMonitors: [Any] = []

    /// Records a status-item click that has already dismissed the panel via MenuBarAgent.
    private var awaitingStatusButtonAction = false

    /// Configures the menu bar item and loads its SwiftUI content.
    func applicationDidFinishLaunching(_ notification: Notification) {
        popover.behavior = .applicationDefined
        // Complete each toggle before the next click can arrive.
        popover.animates = false
        popover.delegate = self
        popover.contentViewController = NSHostingController(rootView: BridgeMenuView(bridge: bridge, updates: updates))

        guard let button = statusItem.button else { return }
        // The asset is a template image, so AppKit tints it for light, dark and highlighted menu bars.
        let icon = NSImage(named: "MenuBarIcon")
        icon?.accessibilityDescription = "Codex Bridge"
        button.image = icon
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
        if awaitingStatusButtonAction {
            awaitingStatusButtonAction = false
            if !popover.isShown { stopMonitoringClicks() }
            if NSApp.currentEvent?.type == .leftMouseUp { return }
        }
        if popover.isShown {
            popover.performClose(nil)
            return
        }
        guard let button = statusItem.button else { return }
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        Task { await bridge.refresh() }
    }

    /// Dismisses on outside clicks and lets the clicked control receive the event.
    func popoverWillShow(_ notification: Notification) {
        guard clickMonitors.isEmpty else { return }
        let mouseDown: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        let global = NSEvent.addGlobalMonitorForEvents(matching: mouseDown) { [weak self] event in
            self?.handleGlobalClick(at: event.locationInWindow)
        }
        let local = NSEvent.addLocalMonitorForEvents(matching: mouseDown) { [weak self] event in
            guard let self else { return event }
            if event.type == .leftMouseDown, event.window === self.statusItem.button?.window {
                return event
            }
            self.awaitingStatusButtonAction = false
            if !self.popover.isShown {
                self.stopMonitoringClicks()
            } else if event.window !== self.popover.contentViewController?.view.window {
                self.popover.performClose(nil)
            }
            return event
        }
        clickMonitors = [global, local].compactMap { $0 }
    }

    /// Dismisses on outside clicks and accounts for the menu bar forwarding its own click.
    private func handleGlobalClick(at point: NSPoint) {
        awaitingStatusButtonAction = false
        guard popover.isShown else {
            stopMonitoringClicks()
            return
        }
        if let frame = statusItem.button?.window?.frame {
            // The screen's top row belongs to the status item, even at maxY.
            awaitingStatusButtonAction = point.x >= frame.minX && point.x < frame.maxX
                && point.y > frame.minY && point.y <= frame.maxY
        }
        popover.performClose(nil)
    }

    /// Keeps monitoring after dismissal only until AppKit forwards the action or another click occurs.
    func popoverDidClose(_ notification: Notification) {
        if !awaitingStatusButtonAction { stopMonitoringClicks() }
    }

    /// Releases the monitors when there is no open panel or action left to observe.
    private func stopMonitoringClicks() {
        clickMonitors.forEach { NSEvent.removeMonitor($0) }
        clickMonitors.removeAll()
    }
}
