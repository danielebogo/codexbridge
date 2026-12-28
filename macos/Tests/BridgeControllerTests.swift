import Foundation
import Testing

// Failure modes:
// - Missing guidance after an empty install, or advising setup after a failed status read
// - A discovered provider missing from the controls after adding its models
// - A bridge that fails again before the status after a successful action is read
// - A failed action mistaken for a recovery
// - A background check reported as a user action
// - A background check that finishes after a newer refresh
// - An app update that promises to restart a bridge this app does not run
// - A usage record that cannot be read, decoded as empty instead of explained
// - A budget pause that turns off subscription or free accounts
// - A problem of an account removed meanwhile that is still announced
// - A configuration that could not be read, taken for the removal of every account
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

    @Test func test_needsFirstProvider_runningEmptyInstall_offersSetupUntilAnAccountIsAdded() async {
        fixture.state = "running"
        let controller = await makeController()
        #expect(controller.needsFirstProvider)

        fixture.connections = ["openrouter-work"]
        await controller.refresh()

        #expect(!controller.needsFirstProvider)
    }

    @Test func test_needsFirstProvider_unreadableConfiguration_doesNotOfferSetup() async {
        fixture.state = "running"
        fixture.modelsError = "Configuration unavailable"

        let controller = await makeController()

        #expect(!controller.needsFirstProvider)
    }

    @Test func test_observer_verifiedAction_reportsItsOutcomeBeforeTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }

        await controller.start()
        await controller.restart()
        await controller.stop()

        #expect(observed == [.responding, .notRunning, .responding, .notRunning, .notExpected, .notRunning])
    }

    @Test func test_replaceApiKey_sendsItOnlyOnStandardInput() async throws {
        fixture.connections = ["openrouter-work"]
        let controller = await makeController()
        let router = try #require(controller.connections.first)

        let isSaved = await controller.replaceApiKey(
            of: router,
            with: "sk-test-new"
        )

        #expect(isSaved)
        #expect(router.hasKey == true)
        #expect(fixture.accountCommands == [["key", "openrouter-work"]])
        #expect(fixture.inputs == ["sk-test-new"])
        #expect(controller.connections.first?.isEnabled == true)
    }

    @Test func test_connect_codexNotUsingTheBridge_runsOnlyThatCommand() async {
        fixture.state = "running"
        fixture.isConnected = false
        let controller = await makeController()
        #expect(controller.isCodexConnected == false)

        await controller.perform(.connect)

        #expect(fixture.commands == ["connect"])
        #expect(controller.issue == nil)
    }

    @Test func test_setKeepsRunning_savedChoice_isReadFromTheLaunchAgent() async {
        fixture.state = "running"
        let controller = await makeController()
        #expect(controller.keepsRunning)

        #expect(await controller.setKeepsRunning(false))
        #expect(!controller.keepsRunning)
        #expect(controller.installation == .bundled)
        fixture.commandExitCode = 1
        fixture.failureText = "Error: Could not save the choice. The bridge starts as before."
        #expect(await !controller.setKeepsRunning(true))

        #expect(!controller.keepsRunning)
        #expect(controller.issue == "Could not save the choice. The bridge starts as before.")
        #expect(fixture.commands == ["keep-running", "keep-running"])
    }

    @Test func test_changePort_failure_explainsItAndReportsTheRealState() async {
        let controller = await makeController()
        fixture.commandExitCode = 1
        fixture.failureText = "Error: The bridge did not become healthy on port 2000.\nThe bridge is running again on port 18787."

        let hasChanged = await controller.changePort(to: 2000)

        #expect(!hasChanged)
        #expect(controller.issue == "The bridge did not become healthy on port 2000.")
        #expect(controller.snapshot?.port == fixture.port)
        #expect(fixture.commands == ["port"])
    }

    @Test func test_observer_failedAction_reportsOnlyTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }
        fixture.commandExitCode = 1

        await controller.start()
        await controller.stop()

        #expect(observed == [.notRunning, .notRunning])
    }

    /// Exercises the same catalog, status and picker commands used by the bundled app.
    @Test func test_addModel_antigravity_refreshesProviderAndSupportsHiding() async throws {
        fixture.provider = "antigravity"
        fixture.catalog = ["gemini"]
        let controller = await makeController()
        let report = await controller.readCatalogs(of: nil)
        fixture.pickerModels = ["antigravity-gemini"]

        await controller.addModel(.init(provider: "antigravity", model: "gemini"))
        let model = try #require(controller.snapshot?.models.first)
        controller.setVisibility(false, of: model)
        await controller.visibilityTask?.value

        #expect(report?.catalogs.first?.provider == "antigravity")
        #expect(controller.accountName(of: model.identity) == "Google Antigravity")
        #expect(fixture.commands == ["add", "hide"])
        #expect(fixture.addedModels == [["antigravity", "gemini"]])
        #expect(fixture.changedModels == ["antigravity-gemini"])
        #expect(controller.snapshot?.models.first?.visible == false)
    }

    @Test func test_observer_modelChange_reportsOnlyTheStatusAfterIt() async {
        let controller = await makeController()
        var observed: [BridgeHealth] = []
        controller.healthObserver = { observed.append($0) }

        await controller.addModel(.init(provider: "claude", model: "fable"))

        #expect(observed == [.notRunning])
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

        #expect(health == .notRunning)
        #expect(observed.isEmpty)
    }

    @Test func test_checkHealth_finishingAfterANewerRefresh_isDiscarded() async {
        let controller = await makeController()
        fixture.state = "running"
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let check = Task { await controller.checkHealth() }
        await suspension.reached()

        fixture.state = "stopped"
        fixture.beforeAnswer = { _ in }
        await controller.refresh()
        suspension.release()

        #expect(await check.value == .inconclusive)
        #expect(controller.snapshot?.state == "stopped")
    }

    @Test func test_checkHealth_finishingDuringANewerRefresh_isDiscarded() async {
        let controller = await makeController()
        fixture.state = "running"
        let olderCheck = MockSuspension()
        fixture.beforeAnswer = { _ in await olderCheck.hold() }
        let check = Task { await controller.checkHealth() }
        await olderCheck.reached()
        fixture.state = "unverified"
        let newerRefresh = MockSuspension()
        fixture.beforeAnswer = { _ in await newerRefresh.hold() }
        let refresh = Task { await controller.refresh() }
        await newerRefresh.reached()

        olderCheck.release()
        #expect(await check.value == .inconclusive)
        #expect(controller.snapshot?.state == "stopped")
        #expect(await controller.checkHealth() == .inconclusive)
        newerRefresh.release()
        await refresh.value

        #expect(controller.snapshot?.state == "unverified")
    }

    @Test func test_monitor_checkOlderThanARefresh_doesNotEndTheOutage() async {
        let notifier = MockBridgeNotifying()
        let controller = await makeController()
        let monitor = BridgeMonitor(
            bridge: controller,
            notifier: notifier,
            defaults: MockUserDefaults()
        )
        for _ in 1...2 { await monitor.check() }
        fixture.state = "running"
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let check = Task { await monitor.check() }
        await suspension.reached()

        fixture.state = "stopped"
        fixture.beforeAnswer = { _ in }
        await controller.refresh()
        suspension.release()
        await check.value

        #expect(notifier.outages == 1)
        #expect(notifier.recoveries == 0)
    }

    @Test(arguments: [(BridgeController.Installation.bundled, true), (.previous, false), (.missing, false)])
    func test_update_restartsOnlyABridgeThisAppRuns(
        installation: BridgeController.Installation,
        restarts: Bool
    ) async throws {
        let fixture = try BridgeControllerFixture(installation: installation)
        let controller = fixture.makeController()

        await controller.restartAfterUpdate()

        #expect(controller.restartsAfterUpdate == restarts)
        #expect(fixture.commands == (restarts ? ["restart"] : []))
    }

    @Test func test_update_stoppedBridge_staysStopped() async {
        fixture.enabled = false
        let controller = fixture.makeController()

        await controller.restartAfterUpdate()

        #expect(!controller.restartsAfterUpdate)
        #expect(fixture.commands.isEmpty)
    }

    /// Keeps an intentional stop when launchd's enabled state cannot be read.
    @Test func test_update_unknownLaunchState_doesNotRestartTheBridge() async {
        fixture.enabled = nil
        let controller = fixture.makeController()

        await controller.restartAfterUpdate()

        #expect(controller.snapshot?.enabled == nil)
        #expect(fixture.commands.isEmpty)
    }

    /// Keeps an intentional stop when the status command fails before reading launchd.
    @Test func test_update_unavailableStatus_doesNotRestartTheBridge() async {
        fixture.statusExitCode = 1
        let controller = fixture.makeController()

        await controller.restartAfterUpdate()

        #expect(controller.snapshot?.enabled == nil)
        #expect(fixture.commands.isEmpty)
    }

    /// Keeps an update restart from overlapping an explicit service change.
    @Test func test_update_activeOperation_doesNotRestartTheBridge() async {
        let controller = await makeController()
        let suspension = MockSuspension()
        fixture.beforeAnswer = { arguments in
            guard arguments.count > 1 else { return }
            await suspension.hold()
        }
        let start = Task { await controller.start() }
        await suspension.reached()

        await controller.restartAfterUpdate()

        suspension.release()
        await start.value
        #expect(fixture.commands == ["start"])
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

    @Test func test_readUsage_record_isDecoded() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.usageAnswer = .init(exitCode: 0, text: #"{"version":1,"days":{"2026-12-22":{"opus":{"provider":"claude","connection":"claude","model":"opus","name":"Opus","billing":"subscription","turns":2,"failed":0,"incomplete":0,"withoutUsage":0,"input":10,"output":5,"cacheRead":0,"cacheWrite":0,"cost":0,"unpriced":0}}}}"#)
        let controller = fixture.makeController()

        let record = try await controller.readUsage().get()

        #expect(record.days["2026-12-22"]?["opus"]?.turns == 2)
    }

    @Test func test_readUsage_unreadable_explainsWithTheBridgesMessage() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.usageAnswer = .init(exitCode: 1, text: "The usage record could not be read. The bridge keeps it aside and starts a new one at the next turn.")
        let controller = fixture.makeController()

        let result = await controller.readUsage()

        #expect(result == .failure(UsageReadError(message: "The usage record could not be read. The bridge keeps it aside and starts a new one at the next turn.")))
    }

    @Test func test_readDiagnostics_report_isDecoded() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.diagnosticsAnswer = .init(exitCode: 0, text: BridgeDiagnostics.fixtureJSON)
        let controller = fixture.makeController()

        let report = await controller.readDiagnostics()

        #expect(report?.turns.count == 2)
    }

    @Test func test_readDiagnostics_failure_isNil() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.diagnosticsAnswer = .init(exitCode: 1, text: "Bridge health probe timed out.")
        let controller = fixture.makeController()

        let report = await controller.readDiagnostics()

        #expect(report == nil)
    }

    @Test func test_readCredits_balances_areDecoded() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.creditsAnswer = .init(exitCode: 0, text: #"{"credits":[{"account":"openrouter-work","currency":"USD","remaining":3.2,"keyLimit":10,"keyRemaining":4},{"account":"openrouter-home","currency":"USD","problem":"signedOut"}]}"#)
        let controller = fixture.makeController()

        let credits = await controller.readCredits()

        #expect(credits == [
            ProviderCredit(account: "openrouter-work", currency: "USD", remaining: 3.2, keyLimit: 10, keyRemaining: 4),
            ProviderCredit(account: "openrouter-home", currency: "USD", problem: "signedOut"),
        ])
    }

    @Test func test_exportDiagnostics_failure_isNil() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.exportAnswer = .init(exitCode: 1, text: "The bridge model configuration could not be read.")
        let controller = fixture.makeController()

        let report = await controller.exportDiagnostics()

        #expect(report == nil)
    }

    @Test func test_refresh_providerProblems_areReported() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.problems = #"[{"connection":"custom-lab","kind":"credits","since":1766400000000},{"connection":"custom-other","kind":"future"}]"#
        let controller = fixture.makeController()

        await controller.refresh()

        #expect(controller.snapshot?.problems == [
            ProviderProblem(connection: "custom-lab", kind: .credits),
            ProviderProblem(connection: "custom-other", kind: .other),
        ])
    }

    @Test func test_refresh_problemOfAnAccountNoLongerListed_isNotCurrent() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["custom-lab"]
        fixture.problems = #"[{"connection":"custom-lab","kind":"auth","since":1},{"connection":"custom-gone","kind":"auth","since":2}]"#
        let controller = fixture.makeController()

        await controller.refresh()

        #expect(controller.snapshot?.currentProblems == [ProviderProblem(connection: "custom-lab", kind: .auth)])
    }

    @Test func test_pausePaidAccounts_pausesPaidAccountsEvenWhenTurnedOff() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "custom-lab", "openrouter-work", "nim-trial"]
        fixture.disabledAccounts = ["custom-lab"]
        let controller = fixture.makeController()
        await controller.refresh()

        let paused = await controller.pausePaidAccounts { true }

        #expect(paused)
        #expect(fixture.accountCommands == [["pause-paid"]])
        #expect(controller.connections.filter(\.isPaused).map(\.id) == ["custom-lab", "openrouter-work"])
    }

    @Test func test_pausePaidAccounts_noLongerDue_pausesNothing() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "openrouter-work"]
        let controller = fixture.makeController()

        let paused = await controller.pausePaidAccounts { false }

        #expect(!paused)
        #expect(fixture.accountCommands.isEmpty)
    }

    @Test func test_pausePaidAccounts_beforeAnyStatus_stillPausesThem() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "openrouter-work"]
        let controller = fixture.makeController()

        let paused = await controller.pausePaidAccounts { true }

        #expect(paused)
        #expect(fixture.accountCommands == [["pause-paid"]])
    }

    @Test func test_addApiAccount_statusUnreadableAfterwards_stillReturnsTheNewAccount() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude"]
        let controller = fixture.makeController()
        await controller.refresh()
        fixture.statusExitCode = 1

        let created = await controller.addApiAccount(
            provider: "openrouter",
            name: "Work",
            baseUrl: nil,
            apiKey: "sk-test-key"
        )

        #expect(created == "openrouter-work")
    }

    @Test func test_replaceModelNames_account_passesTheNames() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["azure-work"]
        let controller = fixture.makeController()
        await controller.refresh()

        let isSaved = await controller.replaceModelNames(
            of: try #require(controller.connections.first),
            with: "gpt-main, gpt-next"
        )

        #expect(isSaved)
        #expect(fixture.accountCommands == [["models", "azure-work", "gpt-main, gpt-next"]])
    }

    @Test func test_pausePaidAccounts_failure_reportsIt() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "openrouter-work"]
        let controller = fixture.makeController()
        await controller.refresh()
        fixture.commandExitCode = 1

        let paused = await controller.pausePaidAccounts { true }

        #expect(!paused)
    }

    @Test func test_refresh_configurationUnreadable_keepsTheAccountsAndTheirProblems() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "custom-lab"]
        fixture.problems = #"[{"connection":"custom-lab","kind":"auth","since":1}]"#
        let controller = fixture.makeController()
        await controller.refresh()
        fixture.connections = []
        fixture.modelsError = "The bridge model configuration could not be read."

        await controller.refresh()

        #expect(controller.connections.map(\.id) == ["claude", "custom-lab"])
        #expect(controller.snapshot?.currentProblems == [ProviderProblem(connection: "custom-lab", kind: .auth)])
    }

    @Test func test_refresh_statusUnreadable_keepsTheAccountsUntilTheNextOne() async throws {
        let fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "custom-lab"]
        let controller = fixture.makeController()
        await controller.refresh()
        fixture.statusExitCode = 1

        await controller.refresh()

        #expect(controller.snapshot == nil)
        #expect(controller.connections.map(\.id) == ["claude", "custom-lab"])
        fixture.statusExitCode = 0
        fixture.modelsError = "The bridge model configuration could not be read."
        await controller.refresh()
        #expect(controller.connections.map(\.id) == ["claude", "custom-lab"])
        fixture.modelsError = nil
        fixture.connections = ["claude"]
        await controller.refresh()
        #expect(controller.connections.map(\.id) == ["claude"])
    }
}
