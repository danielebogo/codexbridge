import AppKit
import Combine
import SwiftUI

/// Owns the Settings window, which stays in memory so it reopens where the user left it.
///
/// AppKit hosts it because SwiftUI's own Settings scene has no supported way to open from a popover on macOS 13.
@MainActor
final class SettingsWindowController: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSToolbarItemValidation, NSSearchFieldDelegate {
    /// Returns from an account to the list, visible only in its details.
    private static let back = NSToolbarItem.Identifier("back")

    /// Starts adding a provider, visible only in the list of providers.
    private static let addProvider = NSToolbarItem.Identifier("addProvider")

    /// The search field, visible only in Models.
    private static let search = NSToolbarItem.Identifier("search")

    /// The services the window presents.
    private let services: AppServices

    /// Keeps the title and the toolbar in step with the visible section.
    private var navigationUpdates: Set<AnyCancellable> = []

    /// Builds the window without showing it.
    init(services: AppServices) {
        self.services = services
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1000, height: 720),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: true
        )
        super.init(window: window)
        window.contentViewController = makeContent()
        window.setContentSize(NSSize(width: 1000, height: 720))
        window.contentMinSize = NSSize(width: 860, height: 520)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.toolbarStyle = .unified
        window.toolbar = makeToolbar()
        window.center()
        window.setFrameAutosaveName("Settings")
        observeNavigation()
    }

    /// Not supported: the window is only created in code.
    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("SettingsWindowController is only created in code.")
    }

    /// Brings the window to the front, even while another app is active.
    func show() {
        NSApp.activate(ignoringOtherApps: true)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    /// Reads again what can change outside the app.
    ///
    /// The window also becomes key when an alert closes. A read started then would compete with the action the
    /// user just confirmed, so this follows the main window, which an alert does not change.
    func windowDidBecomeMain(_ notification: Notification) {
        Task { await services.refresh() }
        // A closed window keeps its views, so the Advanced page does not appear again on its own.
        if services.navigation.section == .advanced { services.diagnostics.start() }
    }

    /// Stops resource reads, which only the open Advanced page needs.
    func windowWillClose(_ notification: Notification) {
        services.diagnostics.stop()
    }

    /// Every item the toolbar can show, so that pages can change its items.
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.sidebarTrackingSeparator, Self.back, .flexibleSpace, Self.search, Self.addProvider]
    }

    /// The items before a page adds its own.
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.sidebarTrackingSeparator, .flexibleSpace]
    }

    /// Creates the back button, the search field and the add button the first time a page shows them.
    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        switch itemIdentifier {
        case Self.search: return makeSearchItem()
        case Self.back:
            let item = makeButtonItem(
                itemIdentifier,
                label: "Back",
                symbol: "chevron.left",
                action: #selector(closeConnection)
            )
            item.isNavigational = true
            return item
        case Self.addProvider:
            return makeButtonItem(
                itemIdentifier,
                label: "Add Provider",
                symbol: "plus",
                action: #selector(addProvider)
            )
        default: return nil
        }
    }

    /// A toolbar button that always acts on this window.
    private func makeButtonItem(
        _ identifier: NSToolbarItem.Identifier,
        label: String,
        symbol: String,
        action: Selector
    ) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.label = label
        item.toolTip = label
        item.image = NSImage(
            systemSymbolName: symbol,
            accessibilityDescription: label
        )
        item.isBordered = true
        item.target = self
        item.action = action
        return item
    }

    /// Returns to the list of providers.
    @objc private func closeConnection() {
        services.navigation.connection = nil
    }

    /// Opens the steps that add a provider.
    @objc private func addProvider() {
        services.navigation.isAddingProvider = true
    }

    /// Only the bridge inside this app can be configured here.
    func validateToolbarItem(_ item: NSToolbarItem) -> Bool {
        item.itemIdentifier != Self.addProvider || services.bridge.installation == .bundled
    }

    /// The field that filters the models.
    private func makeSearchItem() -> NSToolbarItem {
        let item = NSSearchToolbarItem(itemIdentifier: Self.search)
        item.searchField.placeholderString = "Search models"
        item.searchField.stringValue = services.navigation.modelFilter.search
        item.searchField.delegate = self
        item.preferredWidthForSearchField = 220
        return item
    }

    /// Filters the models while the user types.
    func controlTextDidChange(_ notification: Notification) {
        guard let field = notification.object as? NSSearchField else { return }
        services.navigation.modelFilter.search = field.stringValue
    }

    /// The sidebar and the visible section, side by side.
    private func makeContent() -> NSViewController {
        let sidebar = NSHostingController(rootView: SettingsSidebar(services: services))
        let detail = NSHostingController(rootView: SettingsDetail(services: services))
        // The window decides the size. Content that cannot fit scrolls.
        sidebar.sizingOptions = []
        detail.sizingOptions = []
        let sidebarItem = NSSplitViewItem(sidebarWithViewController: sidebar)
        sidebarItem.canCollapse = false
        sidebarItem.minimumThickness = 215
        sidebarItem.maximumThickness = 260
        let split = NSSplitViewController()
        split.addSplitViewItem(sidebarItem)
        split.addSplitViewItem(NSSplitViewItem(viewController: detail))
        return split
    }

    /// A toolbar that aligns the title with the content instead of the sidebar.
    private func makeToolbar() -> NSToolbar {
        let toolbar = NSToolbar(identifier: "Settings")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        return toolbar
    }

    /// Follows the visible section and searches changed outside the field.
    private func observeNavigation() {
        services.navigation.$section
            .combineLatest(services.navigation.$connection)
            .removeDuplicates { $0 == $1 }
            .sink { [weak self] in self?.present($0, connection: $1) }
            .store(in: &navigationUpdates)
        services.navigation.$modelFilter
            .map(\.search)
            .removeDuplicates()
            .sink { [weak self] in self?.showSearch($0) }
            .store(in: &navigationUpdates)
    }

    /// Names what is visible in the title bar and offers the controls that apply to it.
    private func present(
        _ section: SettingsSection,
        connection: BridgeConnection.ID?
    ) {
        let account = section == .providers ? connection : nil
        window?.title = services.bridge.connections.first { $0.id == account }?.name ?? section.rawValue
        show(Self.back, account != nil, at: 1)
        show(Self.search, section == .models)
        show(Self.addProvider, section == .providers && account == nil)
    }

    /// Inserts or removes a toolbar item.
    ///
    /// - Parameter index: Where to insert it, or nil for the end.
    private func show(
        _ identifier: NSToolbarItem.Identifier,
        _ isVisible: Bool,
        at index: Int? = nil
    ) {
        guard let toolbar = window?.toolbar else { return }
        let current = toolbar.items.firstIndex { $0.itemIdentifier == identifier }
        if isVisible, current == nil {
            toolbar.insertItem(withItemIdentifier: identifier, at: index ?? toolbar.items.count)
        } else if !isVisible, let current {
            toolbar.removeItem(at: current)
        }
    }

    /// Clears the field when another part of the app replaces the filter.
    private func showSearch(_ text: String) {
        let item = window?.toolbar?.items.first { $0.itemIdentifier == Self.search } as? NSSearchToolbarItem
        guard let field = item?.searchField, field.stringValue != text else { return }
        field.stringValue = text
    }
}
