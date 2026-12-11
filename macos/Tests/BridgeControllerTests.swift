import Foundation
import Testing

// Failure modes:
// - A bridge that fails again before the status after a successful action is read
// - A failed action mistaken for a recovery
// - A background check reported as a user action
@MainActor
struct BridgeControllerTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    init() throws {
        fixture = try BridgeControllerFixture()
    }

    /// Starts from an installed bridge whose status the panel has already read.
    private func makeController() async -> BridgeController {
        let controller = fixture.makeController()
        await controller.refresh()
        return controller
    }

    @Test func test_observer_verifiedAction_reportsItsOutcomeBeforeTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }

        await controller.start()
        await controller.restart()
        await controller.stop()

        #expect(observed == [.responding, .unresponsive, .responding, .unresponsive, .notExpected, .unresponsive])
    }

    @Test func test_observer_failedAction_reportsOnlyTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }
        fixture.commandExitCode = 1

        await controller.start()
        await controller.stop()

        #expect(observed == [.unresponsive, .unresponsive])
    }

    @Test func test_observer_modelChange_reportsOnlyTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }

        await controller.addModels()

        #expect(observed == [.unresponsive])
    }

    @Test func test_observer_refreshThatFindsARunningBridge_reportsIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }
        fixture.state = "running"

        await controller.refresh()

        #expect(observed == [.responding])
    }

    @Test func test_observer_backgroundCheck_isNotReported() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }

        let health = await controller.checkHealth()

        #expect(health == .unresponsive)
        #expect(observed.isEmpty)
    }

    @Test(arguments: ["start", "restart", "stop"])
    func test_monitor_actionBetweenTwoOutages_reportsBoth(_ action: String) async {
        let notifier = MockBridgeNotifying()
        let defaults = MockUserDefaults()
        let controller = await makeController()
        let monitor = BridgeMonitor(
            bridge: controller,
            notifier: notifier,
            defaults: defaults
        )
        for _ in 1...2 { await monitor.check() }
        #expect(notifier.outages == 1)

        // The status read after the action already fails again, so only the action shows the recovery.
        switch action {
        case "start": await controller.start()
        case "restart": await controller.restart()
        default: await controller.stop()
        }
        let relaunched = BridgeMonitor(
            bridge: await makeController(),
            notifier: notifier,
            defaults: defaults
        )
        for _ in 1...2 { await relaunched.check() }

        #expect(notifier.recoveries == 1)
        #expect(notifier.outages == 2)
    }
}
