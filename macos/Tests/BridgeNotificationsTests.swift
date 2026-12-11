import Foundation
import Testing

// Failure modes:
// - An outage that ends, or a check that is cancelled, before its notification reaches macOS
// - An outage that ends after its notification reached macOS
// - Maintenance that starts while an outage notification is pending, or after it was sent
// - New models dismissed or added while their notification is pending, or a monitor paused by sleep
@MainActor
struct BridgeNotificationsTests {
    /// Supplies failing checks and the results of user actions.
    private let bridge = MockBridgeMonitoring()

    /// Records what would reach macOS.
    private let center = MockUserNotificationCenter()

    /// Keeps a reported outage across monitors, like a relaunch.
    private let defaults = MockUserDefaults()

    /// Connects a monitor of an unresponsive bridge to the real notification code.
    private func makeMonitor() -> BridgeMonitor {
        bridge.stubbedHealth = .unresponsive
        return BridgeMonitor(
            bridge: bridge,
            notifier: BridgeNotifications(center: center),
            defaults: defaults
        )
    }

    /// Runs the two consecutive checks that begin an outage.
    private func checkTwice(_ monitor: BridgeMonitor) async {
        for _ in 1...2 { await monitor.check() }
    }

    @Test func test_outage_stillCurrent_isSubmitted() async {
        await checkTwice(makeMonitor())

        #expect(center.submitted == ["bridge-outage"])
        #expect(center.withdrawn.isEmpty)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_outage_settledBeforeSubmission_isNeverSubmitted(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        center.duringPermissionCheck = { bridge.healthObserver?(settled) }

        await checkTwice(monitor)

        #expect(center.submitted.isEmpty)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_outage_settledAfterSubmission_isWithdrawn(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        center.duringSubmission = { bridge.healthObserver?(settled) }

        await checkTwice(monitor)

        #expect(center.submitted == ["bridge-outage"])
        #expect(center.withdrawn == ["bridge-outage"])
    }

    @Test func test_outage_settledBeforeSubmission_doesNotHideTheNextOutage() async {
        let monitor = makeMonitor()
        center.duringPermissionCheck = { bridge.healthObserver?(.responding) }
        await checkTwice(monitor)
        center.duringPermissionCheck = {}

        await checkTwice(makeMonitor())

        #expect(center.submitted == ["bridge-outage"])
    }

    @Test func test_outage_checkCancelledBeforeSubmission_isReportedByALaterCheck() async {
        let monitor = makeMonitor()
        await monitor.check()
        center.duringPermissionCheck = { withUnsafeCurrentTask { $0?.cancel() } }

        await Task { await monitor.check() }.value
        #expect(center.submitted.isEmpty)
        center.duringPermissionCheck = {}
        await monitor.check()

        #expect(center.submitted == ["bridge-outage"])
    }

    /// Connects a monitor to a real controller with a bridge that does not answer.
    private func makeMonitor(of controller: BridgeController) -> BridgeMonitor {
        BridgeMonitor(
            bridge: controller,
            notifier: BridgeNotifications(center: center),
            defaults: defaults
        )
    }

    @Test(arguments: [Int32(0), 1])
    func test_outage_serviceChangeWhileTheNotificationIsPending_isNotSubmitted(_ exitCode: Int32) async throws {
        let fixture = try BridgeControllerFixture()
        let controller = fixture.makeController()
        await controller.refresh()
        let monitor = makeMonitor(of: controller)
        await monitor.check()
        let permission = MockSuspension()
        center.duringPermissionCheck = { await permission.hold() }
        let check = Task { await monitor.check() }
        await permission.reached()
        let command = MockSuspension()
        fixture.commandExitCode = exitCode
        fixture.beforeAnswer = { if $0.contains("restart") { await command.hold() } }
        let restart = Task { await controller.restart() }
        await command.reached()

        permission.release()
        await check.value

        #expect(center.submitted.isEmpty)
        command.release()
        await restart.value
        #expect(center.submitted.isEmpty)
    }

    @Test func test_outage_serviceChangeThatFailsFirst_isNotSubmitted() async throws {
        let fixture = try BridgeControllerFixture()
        let controller = fixture.makeController()
        await controller.refresh()
        let monitor = makeMonitor(of: controller)
        await monitor.check()
        let permission = MockSuspension()
        center.duringPermissionCheck = { await permission.hold() }
        let check = Task { await monitor.check() }
        await permission.reached()

        fixture.commandExitCode = 1
        await controller.restart()
        permission.release()
        await check.value

        #expect(center.submitted.isEmpty)
    }

    @Test func test_outage_modelChangeWhileTheNotificationIsPending_isSubmitted() async throws {
        let fixture = try BridgeControllerFixture()
        let controller = fixture.makeController()
        await controller.refresh()
        let monitor = makeMonitor(of: controller)
        await monitor.check()
        let permission = MockSuspension()
        center.duringPermissionCheck = { await permission.hold() }
        let check = Task { await monitor.check() }
        await permission.reached()

        await controller.addModels()
        permission.release()
        await check.value

        #expect(center.submitted == ["bridge-outage"])
    }

    @Test func test_outage_failedServiceChangeAfterSubmission_isNotReportedAgain() async throws {
        let fixture = try BridgeControllerFixture()
        let controller = fixture.makeController()
        await controller.refresh()
        let monitor = makeMonitor(of: controller)
        await checkTwice(monitor)

        fixture.commandExitCode = 1
        await controller.restart()
        await checkTwice(monitor)

        #expect(center.submitted == ["bridge-outage"])
        #expect(center.withdrawn.isEmpty)
    }

    @Test func test_outage_serviceChangeDuringSubmission_isNotReportedAgain() async {
        let monitor = makeMonitor()
        center.duringSubmission = { bridge.serviceChangeObserver?() }

        await checkTwice(monitor)
        await checkTwice(monitor)

        #expect(center.submitted == ["bridge-outage"])
        #expect(center.withdrawn.isEmpty)
    }

    /// Builds a monitor whose next discovery finds two new models.
    private func makeMonitorWithNewModels() async -> BridgeMonitor {
        let monitor = makeMonitor()
        bridge.stubbedHealth = .responding
        bridge.stubbedCatalogs = [ModelCatalog(provider: "claude", models: [.init(model: "opus", name: "Opus")])]
        await monitor.check(at: .distantPast)
        bridge.stubbedCatalogs = [
            ModelCatalog(
                provider: "claude",
                models: ["Opus", "Fable", "Sonnet"].map { .init(model: $0.lowercased(), name: $0) }
            ),
        ]
        return monitor
    }

    @Test func test_newModels_stillNew_areSubmittedOnce() async {
        let monitor = await makeMonitorWithNewModels()

        await checkTwice(monitor)

        #expect(center.bodies == ["Fable and Sonnet. Choose Add Models to use them in Codex."])
    }

    @Test func test_newModels_dismissedBeforeSubmission_areNotSubmitted() async {
        let monitor = await makeMonitorWithNewModels()
        center.duringPermissionCheck = { monitor.dismissNewModels() }

        await checkTwice(monitor)

        #expect(center.submitted.isEmpty)
    }

    @Test func test_newModels_allAddedBeforeSubmission_areNotSubmitted() async {
        let monitor = await makeMonitorWithNewModels()
        center.duringPermissionCheck = {
            bridge.addedModels = [.init(provider: "claude", model: "fable"), .init(provider: "claude", model: "sonnet")]
        }

        await checkTwice(monitor)

        #expect(center.submitted.isEmpty)
    }

    @Test func test_newModels_oneAddedBeforeSubmission_announcesTheOther() async {
        let monitor = await makeMonitorWithNewModels()
        center.duringPermissionCheck = { bridge.addedModels = [.init(provider: "claude", model: "fable")] }

        await checkTwice(monitor)

        #expect(center.bodies == ["Sonnet. Choose Add Models to use it in Codex."])
    }

    @Test func test_newModels_checkCancelledBeforeSubmission_areAnnouncedByALaterCheck() async {
        let monitor = await makeMonitorWithNewModels()
        center.duringPermissionCheck = { withUnsafeCurrentTask { $0?.cancel() } }

        await Task { await monitor.check() }.value
        #expect(center.submitted.isEmpty)
        center.duringPermissionCheck = {}
        await checkTwice(monitor)

        #expect(center.submitted == ["new-models"])
    }

    @Test func test_newModels_checkCancelledAfterSubmission_areNotAnnouncedAgain() async {
        let monitor = await makeMonitorWithNewModels()
        center.duringSubmission = { withUnsafeCurrentTask { $0?.cancel() } }

        await Task { await monitor.check() }.value
        await checkTwice(monitor)

        #expect(center.submitted == ["new-models"])
    }
}
