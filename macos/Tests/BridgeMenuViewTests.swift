import SwiftUI
import Testing

// Failure modes:
// - A long model list that makes the panel taller
// - A catalog large enough to push the panel's actions out of the popover
@MainActor
struct BridgeMenuViewTests {
    /// Hosts the Models section with the given number of new models.
    private func panel(newModels count: Int) async throws -> NSHostingController<BridgeMenuView> {
        let bridge = MockBridgeMonitoring()
        let monitor = BridgeMonitor(
            bridge: bridge,
            notifier: MockBridgeNotifying(),
            defaults: MockUserDefaults()
        )
        bridge.stubbedCatalogs = [ModelCatalog(provider: "claude", models: [.init(model: "known", name: "Known")])]
        await monitor.check(at: .distantPast)
        bridge.stubbedCatalogs = [
            ModelCatalog(
                provider: "claude",
                models: (0..<count).map { .init(model: "model-\($0)", name: "A model name of 32 characters \(100 + $0)") }
            ),
        ]
        await monitor.check()
        let panel = BridgePanel()
        panel.section = .models
        let view = BridgeMenuView(
            bridge: try BridgeControllerFixture().makeController(),
            updates: BridgeUpdates(),
            monitor: monitor,
            notifications: BridgeNotifications(center: MockUserNotificationCenter()),
            panel: panel,
            disclosure: ProviderDisclosure()
        )
        try #require(monitor.newModels.count == count)
        return NSHostingController(rootView: view)
    }

    /// Measures the Models section with the given number of configured models.
    private func height(configuredModels count: Int) async throws -> CGFloat {
        let fixture = try BridgeControllerFixture()
        fixture.pickerModels = (0..<count).map { "model-\($0)" }
        let bridge = fixture.makeController()
        await bridge.refresh()
        let panel = BridgePanel()
        panel.section = .models
        let view = BridgeMenuView(
            bridge: bridge,
            updates: BridgeUpdates(),
            monitor: BridgeMonitor(
                bridge: bridge,
                notifier: MockBridgeNotifying(),
                defaults: MockUserDefaults()
            ),
            notifications: BridgeNotifications(center: MockUserNotificationCenter()),
            panel: panel,
            disclosure: ProviderDisclosure()
        )
        return NSHostingController(rootView: view).view.fittingSize.height
    }

    @Test func test_models_manyConfiguredModels_doNotMakeThePanelTaller() async throws {
        let few = try await height(configuredModels: 1)
        let many = try await height(configuredModels: 50)

        #expect(few == many)
    }

    @Test func test_models_largeNewCatalog_fitsASmallViewport() async throws {
        let panel = try await panel(newModels: 50)

        #expect(panel.sizeThatFits(in: CGSize(width: 340, height: 400)).height <= 400)
    }

    @Test func test_models_largeNewCatalog_addsABoundedHeight() async throws {
        let small = try await panel(newModels: 1).view.fittingSize.height
        let large = try await panel(newModels: 50).view.fittingSize.height

        #expect(large > small)
        #expect(large - small <= 72)
    }
}
