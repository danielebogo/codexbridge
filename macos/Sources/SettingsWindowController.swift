import AppKit
import Combine
import SwiftUI

/// Owns the Settings window, which stays in memory so it reopens where the user left it.
///
/// AppKit hosts it because SwiftUI's own Settings scene has no supported way to open from a popover on macOS 13.
@MainActor
final class SettingsWindowController: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSSearchFieldDelegate {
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
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.sidebarTrackingSeparator, .flexibleSpace, Self.search]
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.sidebarTrackingSeparator, .flexibleSpace]
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        guard itemIdentifier == Self.search else { return nil }
        let item = NSSearchToolbarItem(itemIdentifier: itemIdentifier)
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
            .removeDuplicates()
            .sink { [weak self] in self?.present($0) }
            .store(in: &navigationUpdates)
        services.navigation.$modelFilter
            .map(\.search)
            .removeDuplicates()
            .sink { [weak self] in self?.showSearch($0) }
            .store(in: &navigationUpdates)
    }

    /// Names the section in the title bar and offers the search where it applies.
    private func present(_ section: SettingsSection) {
        window?.title = section.rawValue
        guard let toolbar = window?.toolbar else { return }
        let index = toolbar.items.firstIndex { $0.itemIdentifier == Self.search }
        if section == .models, index == nil {
            toolbar.insertItem(withItemIdentifier: Self.search, at: toolbar.items.count)
        } else if section != .models, let index {
            toolbar.removeItem(at: index)
        }
    }

    /// Clears the field when another part of the app replaces the filter.
    private func showSearch(_ text: String) {
        let item = window?.toolbar?.items.first { $0.itemIdentifier == Self.search } as? NSSearchToolbarItem
        guard let field = item?.searchField, field.stringValue != text else { return }
        field.stringValue = text
    }
}
