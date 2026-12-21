import AppKit
import Combine
import SwiftUI

/// Presents the bridge controls from a status item and keeps them open during actions.
@MainActor
final class BridgeMenuBar: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    /// Shares service state between each opening of the popover.
    private let bridge = BridgeController()

    /// Retains the updater across openings of the popover.
    private let updates = BridgeUpdates()

    /// Delivers notifications and opens the panel from them.
    private let notifications = BridgeNotifications()

    /// Keeps the panel's section and pending confirmation between openings.
    private let panel = BridgePanel()

    /// Decides which provider's model list is open beside the panel.
    private let disclosure = ProviderDisclosure()

    /// Checks the bridge and provider catalogs until the app quits.
    private lazy var monitor = BridgeMonitor(
        bridge: bridge,
        notifier: notifications
    )

    /// Retains the icon and its click target for the lifetime of the app.
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

    /// Stays open through button actions and focus changes.
    ///
    /// Closed with `close()`, because `performClose(_:)` refuses while a model list is open beside it.
    private let popover = NSPopover()

    /// Marks the icon, or nil until the status item has its button.
    private var statusDot: StatusDotView?

    /// Keeps the icon in step with the bridge, the updater and the monitor.
    private var indicatorUpdates: AnyCancellable?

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
        popover.contentViewController = NSHostingController(rootView: BridgeMenuView(
            bridge: bridge,
            updates: updates,
            monitor: monitor,
            notifications: notifications,
            panel: panel,
            disclosure: disclosure
        ))

        guard let button = statusItem.button else { return }
        // The asset is a template image, so AppKit tints it for light, dark and highlighted menu bars.
        let icon = NSImage(named: "MenuBarIcon")
        icon?.accessibilityDescription = "Codex Bridge"
        button.image = icon
        statusDot = StatusDotView(over: button)
        observeIndicator()
        button.target = self
        button.action = #selector(togglePopover)
        notifications.open = { [weak self] section in self?.openPanel(at: section) }
        notifications.start()
        monitor.start()
        let restartNeeded = updates.takeBridgeRestartRequest()
        Task {
            if restartNeeded { await bridge.restartAfterUpdate() }
            await updates.check(.launch)
        }
    }

    /// Redraws the icon whenever a state it shows changes.
    private func observeIndicator() {
        indicatorUpdates = Publishers.CombineLatest4(
            monitor.$isUnresponsive,
            bridge.$snapshot,
            updates.$offer,
            monitor.$newModels
        )
        .map { isUnresponsive, snapshot, offer, newModels in
            let added = snapshot?.addedModels ?? []
            return BridgeIndicator(
                isUnresponsive: isUnresponsive,
                isStopped: snapshot?.enabled == false,
                hasUpdate: offer != nil,
                newModels: newModels.filter { !added.contains($0.id) }.count
            )
        }
        .removeDuplicates()
        .sink { [weak self] in self?.show($0) }
    }

    /// Marks the icon and describes the same state in words.
    private func show(_ indicator: BridgeIndicator?) {
        guard let button = statusItem.button else { return }
        let label = indicator?.label ?? "Codex Bridge"
        statusDot?.indicator = indicator
        button.appearsDisabled = indicator == .stopped
        button.setAccessibilityLabel(label)
        button.toolTip = label
    }

    /// Ends unattended checks with the app. The bridge service keeps running.
    func applicationWillTerminate(_ notification: Notification) {
        monitor.pause()
    }

    /// Shows a section for a clicked notification, even if the panel is already open.
    private func openPanel(at section: BridgeSection) {
        panel.section = section
        NSApp.activate(ignoringOtherApps: true)
        if popover.isShown {
            Task { await bridge.refresh() }
        } else {
            showPopover()
        }
    }

    /// Opens the panel and refreshes service and release information independently.
    private func showPopover() {
        guard let button = statusItem.button else { return }
        panel.confirmingStop = false
        panel.opening += 1
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        Task { await updates.check(.panelOpened) }
        Task {
            await notifications.refreshPermission()
            await bridge.refresh()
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
            popover.close()
            return
        }
        showPopover()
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
            } else if !self.belongsToPanel(event.window) {
                self.popover.close()
            }
            return event
        }
        clickMonitors = [global, local].compactMap { $0 }
    }

    /// Whether a window is the panel or a model list opened beside it.
    private func belongsToPanel(_ window: NSWindow?) -> Bool {
        guard let window, let panelWindow = popover.contentViewController?.view.window else { return false }
        return window === panelWindow || window.parent === panelWindow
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
        popover.close()
    }

    /// Keeps monitoring after dismissal only until AppKit forwards the action or another click occurs.
    func popoverDidClose(_ notification: Notification) {
        disclosure.close()
        if !awaitingStatusButtonAction { stopMonitoringClicks() }
    }

    /// Releases the monitors when there is no open panel or action left to observe.
    private func stopMonitoringClicks() {
        clickMonitors.forEach { NSEvent.removeMonitor($0) }
        clickMonitors.removeAll()
    }
}
