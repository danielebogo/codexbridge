import Foundation
import Testing

// Failure modes:
// - An outage that ends, or a check that is cancelled, before its notification reaches macOS
// - An outage that ends after its notification reached macOS
// - Maintenance that starts while an outage notification is pending, or after it was sent
// - Sleep while macOS is accepting an outage notification, followed by the same outage or another one
// - New models dismissed or added while their notification is pending, or a monitor paused by sleep
// - New models added by an action that has not read its result yet, or that failed
// - Sleep while macOS is accepting new models, followed by a check that finds more
// - An event the user turned off, before or while its notification is pending
@MainActor
struct BridgeNotificationsTests {
    /// Supplies failing checks and the results of user actions.
    private let bridge = MockBridgeMonitoring()

    /// Records what would reach macOS.
    private let center = MockUserNotificationCenter()

    /// Keeps a reported outage across monitors, like a relaunch.
    private let defaults = MockUserDefaults()

    /// The notification text for new models, in the language of the Mac running the tests.
    private func announcement(_ names: String...) -> String {
        "\(names.formatted(.list(type: .and))). Open Settings to add \(names.count == 1 ? "it" : "them") to Codex."
    }

    /// Connects a monitor of an unresponsive bridge to the real notification code.
    private func makeMonitor() -> BridgeMonitor {
        bridge.stubbedHealth = .unresponsive
        return BridgeMonitor(
            bridge: bridge,
            notifier: BridgeNotifications(
                center: center,
                defaults: defaults
            ),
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
            notifier: BridgeNotifications(
                center: center,
                defaults: defaults
            ),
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

        await controller.addModel(.init(provider: "claude", model: "fable"))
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

    /// Pauses a check, as sleep does, after macOS received its outage notification and before macOS answers.
    private func pauseDuringOutageSubmission(
        of monitor: BridgeMonitor,
        _ submission: MockSuspension
    ) async -> Task<Void, Never> {
        await monitor.check()
        center.duringSubmission = { await submission.hold() }
        let check = Task { await monitor.check() }
        await submission.reached()
        center.duringSubmission = {}
        check.cancel()
        monitor.pause()
        return check
    }

    @Test func test_outage_sameOutageDuringAnEarlierSubmission_isNotSubmittedAgain() async {
        let monitor = makeMonitor()
        let submission = MockSuspension()
        let earlier = await pauseDuringOutageSubmission(of: monitor, submission)

        await checkTwice(monitor)
        #expect(center.submitted == ["bridge-outage"])
        submission.release()
        await earlier.value
        await checkTwice(monitor)
        await checkTwice(makeMonitor())

        #expect(center.submitted == ["bridge-outage"])
        #expect(center.withdrawn.isEmpty)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_outage_laterOutageDuringAnEarlierSubmission_isNotWithdrawnByIt(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        let submission = MockSuspension()
        let earlier = await pauseDuringOutageSubmission(of: monitor, submission)
        bridge.healthObserver?(settled)

        await checkTwice(monitor)
        #expect(center.submitted == ["bridge-outage"])
        submission.release()
        await earlier.value
        #expect(center.withdrawn == ["bridge-outage"])
        await checkTwice(monitor)

        #expect(center.submitted == ["bridge-outage", "bridge-outage"])
        #expect(center.withdrawn == ["bridge-outage"])
    }

    @Test(arguments: [BridgeHealth.unresponsive, .responding])
    func test_outage_earlierSubmissionRefused_isRetried(_ meanwhile: BridgeHealth) async {
        let monitor = makeMonitor()
        let submission = MockSuspension()
        let earlier = await pauseDuringOutageSubmission(of: monitor, submission)
        bridge.healthObserver?(meanwhile)
        await checkTwice(monitor)

        center.submissionError = CancellationError()
        submission.release()
        await earlier.value
        center.submissionError = nil
        await checkTwice(monitor)

        #expect(center.submitted == ["bridge-outage", "bridge-outage"])
        #expect(center.withdrawn.isEmpty)
    }

    @Test func test_outage_serviceChangeDuringAnEarlierSubmission_isNotReportedAgain() async {
        let monitor = makeMonitor()
        let submission = MockSuspension()
        let earlier = await pauseDuringOutageSubmission(of: monitor, submission)

        bridge.serviceChangeObserver?()
        await checkTwice(monitor)
        submission.release()
        await earlier.value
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

        #expect(center.bodies == [announcement("Fable", "Sonnet")])
    }

    @Test func test_newModels_ofATurnedOffAccount_areNotSubmitted() async {
        let monitor = await makeMonitorWithNewModels()
        bridge.disabledAccounts = ["claude"]

        await checkTwice(monitor)

        #expect(center.submitted.isEmpty)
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

        #expect(center.bodies == [announcement("Sonnet")])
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

    /// Starts adding a new model while its notification waits for permission, then lets the notification
    /// continue before the action has read its result.
    private func addModelsDuringAnnouncement(
        _ fixture: BridgeControllerFixture,
        outcome: () -> Void
    ) async -> BridgeMonitor {
        fixture.state = "running"
        fixture.pickerModels = ["opus"]
        fixture.catalog = ["opus"]
        let controller = fixture.makeController()
        await controller.refresh()
        let monitor = makeMonitor(of: controller)
        await monitor.check(at: .distantPast)
        fixture.catalog = ["opus", "fable"]
        let permission = MockSuspension()
        center.duringPermissionCheck = { await permission.hold() }
        let check = Task { await monitor.check() }
        await permission.reached()
        outcome()
        let status = MockSuspension()
        fixture.beforeAnswer = { if $0[0].hasSuffix("app-state.js") { await status.hold() } }
        let action = Task { await controller.addModel(.init(provider: "claude", model: "fable")) }
        await status.reached()

        permission.release()
        await check.value
        #expect(center.submitted.isEmpty)

        center.duringPermissionCheck = {}
        fixture.beforeAnswer = { _ in }
        status.release()
        await action.value
        return monitor
    }

    @Test func test_newModels_addedByAnActionThatIsStillFinishing_areNotSubmitted() async throws {
        let fixture = try BridgeControllerFixture()
        let monitor = await addModelsDuringAnnouncement(fixture) { fixture.pickerModels = ["opus", "fable"] }

        await checkTwice(monitor)

        #expect(center.submitted.isEmpty)
    }

    @Test func test_newModels_notAddedByAFailedAction_areAnnouncedAfterIt() async throws {
        let fixture = try BridgeControllerFixture()
        let monitor = await addModelsDuringAnnouncement(fixture) { fixture.commandExitCode = 1 }

        await checkTwice(monitor)

        #expect(center.bodies == [announcement("fable")])
    }

    @Test func test_newModels_unreadableModelList_areAnnouncedOnceItIsRead() async throws {
        let fixture = try BridgeControllerFixture()
        let monitor = await addModelsDuringAnnouncement(fixture) { fixture.statusExitCode = 1 }

        await checkTwice(monitor)
        #expect(center.submitted.isEmpty)
        fixture.statusExitCode = 0
        await checkTwice(monitor)

        #expect(center.bodies == [announcement("fable")])
    }

    /// Pauses a check, as sleep does, after macOS received its new models and before macOS answers.
    private func pauseDuringSubmission(
        of monitor: BridgeMonitor,
        _ submission: MockSuspension
    ) async -> Task<Void, Never> {
        center.duringSubmission = { await submission.hold() }
        let check = Task { await monitor.check() }
        await submission.reached()
        center.duringSubmission = {}
        check.cancel()
        monitor.pause()
        bridge.stubbedCatalogs = [
            ModelCatalog(
                provider: "claude",
                models: ["Opus", "Fable", "Sonnet", "Haiku"].map { .init(model: $0.lowercased(), name: $0) }
            ),
        ]
        return check
    }

    @Test func test_newModels_checkDuringAnEarlierSubmission_announcesOnlyLaterModels() async {
        let monitor = await makeMonitorWithNewModels()
        let submission = MockSuspension()
        let earlier = await pauseDuringSubmission(of: monitor, submission)

        await monitor.check(at: .distantFuture)
        submission.release()
        await earlier.value
        await checkTwice(monitor)

        #expect(center.bodies == [
            announcement("Fable", "Sonnet"),
            announcement("Haiku"),
        ])
    }

    @Test func test_newModels_earlierSubmissionAccepted_keepsModelsQueuedSince() async {
        let monitor = await makeMonitorWithNewModels()
        let submission = MockSuspension()
        let earlier = await pauseDuringSubmission(of: monitor, submission)
        bridge.isModelListCurrent = false

        await monitor.check(at: .distantFuture)
        submission.release()
        await earlier.value
        bridge.isModelListCurrent = true
        await checkTwice(monitor)

        #expect(center.bodies == [
            announcement("Fable", "Sonnet"),
            announcement("Haiku"),
        ])
    }

    @Test func test_newModels_earlierSubmissionRefused_announcesItsModelsAgain() async {
        let monitor = await makeMonitorWithNewModels()
        let submission = MockSuspension()
        let earlier = await pauseDuringSubmission(of: monitor, submission)
        bridge.isModelListCurrent = false
        await monitor.check(at: .distantFuture)

        center.submissionError = CancellationError()
        submission.release()
        await earlier.value
        center.submissionError = nil
        bridge.isModelListCurrent = true
        await checkTwice(monitor)

        #expect(center.bodies == [
            announcement("Fable", "Sonnet"),
            announcement("Fable", "Sonnet", "Haiku"),
        ])
    }

    @Test func test_choices_byDefault_allowEveryNotification() {
        let notifications = BridgeNotifications(
            center: center,
            defaults: defaults
        )

        #expect(NotificationEvent.allCases.allSatisfy { notifications[$0] })
    }

    @Test func test_outage_turnedOff_isReportedOnlyAfterItIsTurnedOn() async {
        let choices = BridgeNotifications(
            center: center,
            defaults: defaults
        )
        choices[.unresponsive] = false
        // A second instance reads the saved choice, as the app does after a relaunch.
        let monitor = makeMonitor()
        await checkTwice(monitor)
        #expect(center.submitted.isEmpty)

        choices[.unresponsive] = true
        await checkTwice(makeMonitor())

        #expect(center.submitted == ["bridge-outage"])
    }

    @Test func test_newModels_turnedOffWhilePending_areNotSubmitted() async {
        let notifications = BridgeNotifications(
            center: center,
            defaults: defaults
        )
        center.duringPermissionCheck = { notifications[.newModels] = false }

        let accepted = await notifications.notify(.newModels) {
            .newModels([DiscoveredModel(id: .init(provider: "claude", model: "fable"), name: "Fable")])
        }

        #expect(!accepted)
        #expect(center.submitted.isEmpty)
    }
}
