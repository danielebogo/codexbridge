import Testing

// Failure modes:
// - An outage that ends, or a check that is cancelled, before its notification reaches macOS
// - An outage that ends after its notification reached macOS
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
}
