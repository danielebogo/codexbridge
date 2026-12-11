import SwiftUI
import Testing

// Failure modes:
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
            panel: panel
        )
        try #require(monitor.newModels.count == count)
        return NSHostingController(rootView: view)
    }

    @Test func test_models_largeNewCatalog_fitsASmallViewport() async throws {
        let panel = try await panel(newModels: 50)

        #expect(panel.sizeThatFits(in: CGSize(width: 355, height: 400)).height <= 400)
    }

    @Test func test_models_largeNewCatalog_addsABoundedHeight() async throws {
        let small = try await panel(newModels: 1).view.fittingSize.height
        let large = try await panel(newModels: 50).view.fittingSize.height

        #expect(large > small)
        #expect(large - small <= 72)
    }
}
