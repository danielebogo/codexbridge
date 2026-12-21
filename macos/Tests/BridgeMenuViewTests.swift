import SwiftUI
import Testing

// Failure modes:
// - A catalog large enough to push the panel's actions out of the popover
// - A Stop that acts on the first click, or a confirmation left without a way out
// - A panel command that does not reach Settings
@MainActor
struct BridgeMenuViewTests {
    /// Services over a running bridge and the given number of new models.
    private func makeServices(newModels count: Int) async throws -> AppServices {
        let monitored = MockBridgeMonitoring()
        let fixture = try BridgeControllerFixture()
        fixture.state = "running"
        fixture.pickerModels = ["opus"]
        fixture.connections = ["claude"]
        let bridge = fixture.makeController()
        await bridge.refresh()
        let services = AppServices.isolated(
            bridge: bridge,
            monitored: monitored
        )
        monitored.stubbedCatalogs = [ModelCatalog(provider: "claude", models: [.init(model: "known", name: "Known")])]
        await services.monitor.check(at: .distantPast)
        monitored.stubbedCatalogs = [
            ModelCatalog(
                provider: "claude",
                models: (0..<count).map { .init(model: "model-\($0)", name: "A model name of 32 characters \(100 + $0)") }
            ),
        ]
        await services.monitor.check()
        try #require(services.newModels.count == count)
        return services
    }

    /// The height of the panel.
    private func height(
        _ services: AppServices,
        panel: BridgePanel
    ) -> CGFloat {
        NSHostingController(rootView: BridgeMenuView(
            services: services,
            panel: panel,
            openSettings: {}
        )).view.fittingSize.height
    }

    @Test func test_newModels_largeCatalog_addsABoundedHeight() async throws {
        let few = height(try await makeServices(newModels: 4), panel: BridgePanel())
        let many = height(try await makeServices(newModels: 50), panel: BridgePanel())

        #expect(few == many)
        // The panel must fit below the menu bar of the smallest supported display.
        #expect(many <= 700)
    }

    @Test func test_stop_firstClick_onlyAsksForConfirmation() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.state = "running"
        let bridge = fixture.makeController()
        await bridge.refresh()
        let panel = BridgePanel()
        let window = PanelTestWindow(ServiceControls(
            bridge: bridge,
            panel: panel
        ))

        try window.click(CGPoint(x: 260, y: window.frame.height - 15))
        for _ in 0..<100 where !panel.confirmingStop { try await Task.sleep(for: .milliseconds(10)) }

        #expect(panel.confirmingStop)
        #expect(fixture.commands.isEmpty)
    }

    @Test func test_menu_settings_opensTheWindow() async throws {
        let services = try await makeServices(newModels: 0)
        var openings = 0
        let window = PanelTestWindow(PanelMenu(
            bridge: services.bridge,
            updates: services.updates,
            openSettings: { openings += 1 }
        ))

        try window.click(CGPoint(x: 100, y: window.frame.height - 6 - 14))
        for _ in 0..<100 where openings == 0 { try await Task.sleep(for: .milliseconds(10)) }

        #expect(openings == 1)
    }
}
