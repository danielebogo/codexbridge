import AppKit
import Combine
import SwiftUI

/// Presents the bridge controls from a status item and keeps them open during actions.
@MainActor
final class BridgeMenuBar: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    /// The state shared by the panel and the Settings window.
    private let services = AppServices()

    /// Keeps a pending confirmation between refreshes of the panel.
    private let panel = BridgePanel()

    /// Built when first needed, because most sessions only use the panel.
    private lazy var settings = SettingsWindowController(services: services)

    /// Retains the icon and its click target for the lifetime of the app.
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

    /// Stays open through button actions and focus changes.
    private let popover = NSPopover()

    /// Marks the icon, or nil until the status item has its button.
    private var statusDot: StatusDotView?

    /// Keeps the icon in step with the bridge, the updater and the monitor.
    private var indicatorUpdates: AnyCancellable?

    /// Hands the API account problems of each status to the alerts.
    private var problemUpdates: AnyCancellable?

    /// Forgets what the monitor remembers about accounts that each status no longer lists.
    private var accountUpdates: AnyCancellable?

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
            services: services,
            panel: panel,
            openSettings: { [weak self] in self?.showSettings() }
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
        services.notifications.open = { [weak self] in self?.open($0) }
        services.notifications.start()
        services.monitor.start()
        services.usage.start()
        services.alerts.start()
        observeProblems()
        observeAccounts()
        let restartNeeded = services.updates.takeBridgeRestartRequest()
        Task {
            if restartNeeded { await services.bridge.restartAfterUpdate() }
            services.updates.start()
        }
    }

    /// Redraws the icon whenever a state it shows changes.
    private func observeIndicator() {
        indicatorUpdates = Publishers.CombineLatest4(
            services.monitor.$isUnresponsive,
            services.bridge.$snapshot,
            services.updates.$offer,
            services.monitor.$newModels
        )
        .map { [bridge = services.bridge] isUnresponsive, snapshot, offer, newModels in
            // Read from the published values: the services still hold the previous ones while these arrive. Without a
            // status, the bridge still knows the accounts.
            let disabled = Set((snapshot?.connections ?? bridge.connections).filter { !$0.isEnabled }.map(\.id))
            return BridgeIndicator(
                isUnresponsive: isUnresponsive,
                isStopped: snapshot?.enabled == false,
                hasUpdate: offer != nil,
                newModels: newModels.waiting(
                    added: snapshot?.addedModels ?? [],
                    disabledAccounts: disabled
                ).count
            )
        }
        .removeDuplicates()
        .sink { [weak self] in self?.show($0) }
    }

    /// Announces API account problems as statuses report them. A status that could not be read changes nothing, and
    /// one that repeats a problem lets the alerts try again a notification macOS did not accept.
    private func observeProblems() {
        problemUpdates = services.bridge.$snapshot
            .compactMap { $0?.currentProblems }
            .sink { [weak self] problems in
                Task { @MainActor in await self?.services.alerts.observe(problems) }
            }
    }

    /// Forgets accounts removed outside the app, so their new models leave the icon and the lists. A status that
    /// could not be read changes nothing.
    ///
    /// Only a change in the accounts, or in the models they name, counts, so a removed default login that is being signed in again in Add
    /// Provider keeps what its check found until its models are added.
    private func observeAccounts() {
        accountUpdates = services.bridge.$snapshot
            .compactMap { $0 }
            .removeDuplicates {
                $0.modelsError == $1.modelsError
                    && $0.connections?.map(\.id) == $1.connections?.map(\.id)
                    && $0.connections?.map(\.modelNames) == $1.connections?.map(\.modelNames)
                    && $0.removedLogins == $1.removedLogins
            }
            .sink { [weak self] snapshot in
                Task { @MainActor in await self?.services.forgetAccounts(missingFrom: snapshot) }
            }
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
        services.monitor.pause()
        services.usage.stop()
        services.alerts.stop()
        services.diagnostics.stop()
    }

    /// Closes the panel and brings the Settings window to the front.
    func showSettings() {
        popover.close()
        settings.show()
    }

    /// Shows what a clicked notification is about, even if the panel is already open.
    private func open(_ destination: BridgeDestination) {
        switch destination {
        case .newModels:
            services.navigation.showNewModels()
            showSettings()
        case .updates:
            services.navigation.section = .general
            showSettings()
        case .providers:
            services.navigation.showProviders()
            showSettings()
        case .usage:
            services.navigation.section = .usage
            showSettings()
        case .panel:
            NSApp.activate(ignoringOtherApps: true)
            if popover.isShown {
                Task { await services.bridge.refresh() }
            } else {
                showPopover()
            }
        }
    }

    /// Opens the panel and refreshes service and release information independently.
    private func showPopover() {
        guard let button = statusItem.button else { return }
        panel.confirmingStop = false
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        Task { await services.updates.check(.panelOpened) }
        Task { await services.bridge.refresh() }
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
            } else if event.window !== self.popover.contentViewController?.view.window {
                self.popover.close()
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
        popover.close()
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
