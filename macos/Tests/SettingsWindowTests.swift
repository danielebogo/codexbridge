import AppKit
import Testing

// Failure modes:
// - A section that cannot be opened, or a title and toolbar left over from another one
// - A review of new models that keeps an old search or filter
// - A read started by a closing alert that takes the place of the confirmed action
// - A closed window that is released and cannot be opened again
// - An Add Provider sheet closed by a notification that opens another section, leaving its account behind
@MainActor
struct SettingsWindowTests {
    /// Builds a window over isolated services.
    private func makeController() throws -> (SettingsWindowController, AppServices) {
        _ = NSApplication.shared
        let services = AppServices.isolated(bridge: try BridgeControllerFixture().makeController())
        return (SettingsWindowController(services: services), services)
    }

    @Test func test_window_everySection_hasItsTitleAndOnlyModelsHasSearch() throws {
        let (controller, services) = try makeController()
        let window = try #require(controller.window)

        for section in SettingsSection.allCases {
            services.navigation.section = section
            window.contentView?.layoutSubtreeIfNeeded()

            #expect(window.title == section.rawValue)
            #expect((window.toolbar?.items.contains { $0 is NSSearchToolbarItem } == true) == (section == .models))
        }
    }

    @Test func test_providers_openAccount_offersTheWayBackInsteadOfAdding() async throws {
        _ = NSApplication.shared
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude"]
        let bridge = fixture.makeController()
        await bridge.refresh()
        let services = AppServices.isolated(bridge: bridge)
        let window = try #require(SettingsWindowController(services: services).window)
        func labels() -> Set<String> { Set(window.toolbar?.items.map(\.label) ?? []) }

        services.navigation.showConnection("claude")
        #expect(window.title == "Claude Code")
        #expect(labels().contains("Back") && !labels().contains("Add Provider"))

        services.navigation.connection = nil
        #expect(window.title == "Providers")
        #expect(!labels().contains("Back") && labels().contains("Add Provider"))

        services.navigation.showConnection("claude")
        services.navigation.section = .general
        #expect(services.navigation.connection == nil)
        #expect(labels().isDisjoint(with: ["Back", "Add Provider"]))
    }

    @Test func test_search_typedAndReplaced_staysInStepWithTheFilter() throws {
        let (controller, services) = try makeController()
        services.navigation.section = .models
        let item = controller.window?.toolbar?.items.first { $0 is NSSearchToolbarItem } as? NSSearchToolbarItem
        let field = try #require(item?.searchField)
        field.stringValue = "opus"
        controller.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: field))
        #expect(services.navigation.modelFilter.search == "opus")

        services.navigation.showNewModels()

        #expect(services.navigation.modelFilter == ModelFilter(scope: .new))
        #expect(field.stringValue.isEmpty)
    }

    @Test func test_window_closed_keepsItsSectionForTheNextOpening() throws {
        let (controller, services) = try makeController()
        services.navigation.section = .privacy

        controller.window?.close()

        #expect(controller.window?.title == "Privacy")
        #expect(controller.window?.isReleasedWhenClosed == false)
    }

    @Test func test_window_keyAfterAnAlert_doesNotStartARead() async throws {
        let (controller, services) = try makeController()
        let window = try #require(controller.window)

        NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
        for _ in 0..<20 { await Task.yield() }
        #expect(services.bridge.snapshot == nil)
        #expect(services.bridge.operation == nil)

        NotificationCenter.default.post(name: NSWindow.didBecomeMainNotification, object: window)
        for _ in 0..<100 where services.bridge.snapshot == nil { try await Task.sleep(for: .milliseconds(10)) }

        #expect(services.bridge.snapshot != nil)
    }

    @Test func test_addProvider_anotherSectionOpened_keepsTheSameSheet() throws {
        let (controller, services) = try makeController()
        let window = try #require(controller.window)
        window.orderFront(nil)
        defer { window.close() }
        services.navigation.section = .providers
        services.navigation.isAddingProvider = true
        let opened = try #require(sheet(of: window))

        services.navigation.section = .usage

        #expect(sheet(of: window) === opened)
        #expect(services.navigation.isAddingProvider)
    }

    /// Lets SwiftUI present or dismiss sheets, then returns the window's sheet.
    private func sheet(of window: NSWindow) -> NSWindow? {
        for _ in 0..<20 where window.attachedSheet == nil {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        return window.attachedSheet
    }
}
