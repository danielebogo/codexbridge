import Foundation
import Testing

// Failure modes:
// - A single failed check, or failures separated by a check that proves nothing
// - The same outage reported again after a failed restart
// - An intentional stop mistaken for an outage
// - An outage resolved by a user action between checks, or while its notification is delivered
// - A provider that disappears and comes back, or a baseline lost on relaunch
// - Sleep or app exit while a check is in progress
// - A provider that stops answering and takes its models off the list
// - A manual refresh that starts while a discovery is running
// - Codex's configuration edited for a moment, unreadable, or changed by an intentional stop
// - An account that never signed in, stays signed out across relaunches, or signs out again
// - New models of an account removed while the app was closed
// - A sign-in notice that still names an account after it answered or was removed, even while macOS takes the notice
// - A key replaced during a discovery and never checked, or checked after the account was removed
// - Models an account no longer names, still offered while it cannot be checked
// - A changed account checked twice, once by the user and once from the queue
// - A skipped check still reported after a newer one answered
// - A dismissed model of an account whose names were changed in Terminal, still offered
// - Model names changed in Terminal during a discovery, which brings the old models back
@MainActor
struct BridgeMonitorTests {
    private let bridge = MockBridgeMonitoring()
    private let notifier = MockBridgeNotifying()
    private let defaults = MockUserDefaults()

    private func makeMonitor() -> BridgeMonitor {
        BridgeMonitor(
            bridge: bridge,
            notifier: notifier,
            defaults: defaults
        )
    }

    private func check(
        _ monitor: BridgeMonitor,
        _ results: [BridgeHealth]
    ) async {
        for result in results {
            bridge.stubbedHealth = result
            await monitor.check()
        }
    }

    private func catalog(
        _ provider: String,
        _ models: String...
    ) -> ModelCatalog {
        ModelCatalog(
            provider: provider,
            models: models.map { .init(model: $0, name: $0.uppercased()) }
        )
    }

    private func discover(
        _ monitor: BridgeMonitor,
        _ catalogs: [ModelCatalog]?
    ) async {
        bridge.stubbedCatalogs = catalogs
        // Each call is far enough apart for discovery to be due.
        await monitor.check(at: Date(timeIntervalSince1970: Double(bridge.catalogCallCount) * 1_000_000))
    }

    @Test func test_health_twoConsecutiveFailures_notifiesOnceUntilRecovery() async {
        let monitor = makeMonitor()

        await check(monitor, [.unresponsive])
        #expect(notifier.outages == 0)
        await check(monitor, [.unresponsive, .unresponsive, .inconclusive, .unresponsive, .unresponsive])
        #expect(notifier.outages == 1)
        await check(monitor, [.responding, .unresponsive, .unresponsive])

        #expect(notifier.outages == 2)
        #expect(notifier.recoveries == 1)
    }

    @Test func test_health_failuresThatAreNotConsecutive_doNotNotify() async {
        await check(makeMonitor(), [.unresponsive, .inconclusive, .unresponsive, .responding, .unresponsive, .notExpected, .unresponsive])

        #expect(notifier.outages == 0)
    }

    @Test func test_health_intentionalStop_endsTheOutageWithoutNotifying() async {
        await check(makeMonitor(), [.notExpected, .notExpected, .notExpected])
        #expect(notifier.outages == 0)

        await check(makeMonitor(), [.unresponsive, .unresponsive, .notExpected])

        #expect(notifier.outages == 1)
        #expect(notifier.recoveries == 1)
    }

    @Test func test_health_relaunchDuringAReportedOutage_doesNotNotifyAgain() async {
        await check(makeMonitor(), [.unresponsive, .unresponsive])

        let relaunched = makeMonitor()
        await check(relaunched, [.unresponsive, .inconclusive, .unresponsive, .unresponsive])
        #expect(notifier.outages == 1)
        await check(relaunched, [.responding])
        await check(makeMonitor(), [.unresponsive, .unresponsive])

        #expect(notifier.recoveries == 1)
        #expect(notifier.outages == 2)
    }

    @Test func test_health_relaunchAfterAStop_reportsTheNextOutage() async {
        await check(makeMonitor(), [.unresponsive, .unresponsive, .notExpected])

        await check(makeMonitor(), [.unresponsive, .unresponsive])

        #expect(notifier.outages == 2)
    }

    @Test func test_health_refusedNotification_isRetriedUntilDelivered() async {
        notifier.stubbedDelivery = false
        await check(makeMonitor(), [.unresponsive, .unresponsive])
        let relaunched = makeMonitor()

        await check(relaunched, [.unresponsive, .unresponsive])
        #expect(notifier.outages == 2)
        notifier.stubbedDelivery = true
        await check(relaunched, [.unresponsive, .unresponsive, .unresponsive])

        #expect(notifier.outages == 3)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_observer_outageSettledBetweenChecks_reportsTheNextOutage(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        await check(monitor, [.unresponsive, .unresponsive])

        bridge.healthObserver?(settled)
        #expect(notifier.recoveries == 1)
        await check(monitor, [.unresponsive])
        #expect(notifier.outages == 1)
        await check(monitor, [.unresponsive, .unresponsive])

        #expect(notifier.outages == 2)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_observer_outageSettledBeforeARelaunch_reportsTheNextOutage(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        await check(monitor, [.unresponsive, .unresponsive])
        bridge.healthObserver?(settled)

        await check(makeMonitor(), [.unresponsive, .unresponsive])

        #expect(notifier.outages == 2)
    }

    @Test func test_observer_failuresSeenByAUserAction_doNotCountAsChecks() async {
        let monitor = makeMonitor()
        await check(monitor, [.unresponsive])

        bridge.healthObserver?(.unresponsive)
        #expect(notifier.outages == 0)
        bridge.healthObserver?(.inconclusive)
        await check(monitor, [.unresponsive])

        #expect(notifier.outages == 1)
    }

    @Test func test_observer_settledDuringACheck_discardsItsFailure() async {
        let monitor = makeMonitor()
        bridge.duringHealthCheck = { bridge.healthObserver?(.responding) }
        await check(monitor, [.unresponsive])
        bridge.duringHealthCheck = {}

        await check(monitor, [.unresponsive])
        #expect(notifier.outages == 0)
        await check(monitor, [.unresponsive])

        #expect(notifier.outages == 1)
    }

    @Test(arguments: [BridgeHealth.responding, .notExpected])
    func test_observer_settledDuringDelivery_withdrawsTheNotification(_ settled: BridgeHealth) async {
        let monitor = makeMonitor()
        notifier.duringDelivery = { bridge.healthObserver?(settled) }
        await check(monitor, [.unresponsive, .unresponsive])
        #expect(notifier.recoveries == 1)
        notifier.duringDelivery = {}

        await check(makeMonitor(), [.unresponsive, .unresponsive])

        #expect(notifier.outages == 2)
        #expect(notifier.recoveries == 1)
    }

    @Test func test_health_failuresAcrossSleep_doNotNotify() async {
        let monitor = makeMonitor()

        await check(monitor, [.unresponsive])
        monitor.pause()
        await check(monitor, [.unresponsive])

        #expect(notifier.outages == 0)
    }

    @Test func test_check_cancelledInProgress_discardsItsResult() async {
        let monitor = makeMonitor()
        await check(monitor, [.unresponsive])
        let discoveries = bridge.catalogCallCount

        let task = Task {
            bridge.duringHealthCheck = { withUnsafeCurrentTask { $0?.cancel() } }
            await monitor.check(at: .distantFuture)
        }
        await task.value

        #expect(notifier.outages == 0)
        #expect(bridge.catalogCallCount == discoveries)
    }

    @Test func test_discovery_firstCatalogPerProvider_isASilentBaseline() async {
        let monitor = makeMonitor()

        await discover(monitor, [catalog("claude", "opus")])
        await discover(monitor, [catalog("claude", "opus"), catalog("grok", "grok-4")])

        #expect(notifier.announcedModels.isEmpty)
        #expect(monitor.newModels.isEmpty)
    }

    /// Checks that a new provider's first catalog stays silent and later additions are attributed to it.
    @Test func test_discovery_antigravity_announcesOnlyNewModels() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus")])
        await discover(monitor, [catalog("antigravity", "gemini")])

        await discover(monitor, [catalog("antigravity", "gemini", "carbon")])

        #expect(notifier.announcedModels == [["carbon"]])
        #expect(monitor.newModels.map(\.id) == [.init(provider: "antigravity", model: "carbon")])
    }

    @Test func test_discovery_newModels_areAnnouncedTogetherOnce() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus"), catalog("grok", "grok-4")])

        await discover(monitor, [catalog("claude", "opus", "fable", "fable"), catalog("grok", "grok-4", "grok-5")])
        await discover(monitor, [catalog("claude", "opus", "fable"), catalog("grok", "grok-4", "grok-5")])

        #expect(notifier.announcedModels == [["fable", "grok-5"]])
        #expect(monitor.newModels.map(\.id.model) == ["fable", "grok-5"])
    }

    @Test func test_discovery_unavailableProvider_keepsItsBaseline() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus", "sonnet")])

        for catalogs in [nil, [], [catalog("claude")], [catalog("claude", "opus")]] { await discover(monitor, catalogs) }
        await discover(monitor, [catalog("claude", "opus", "sonnet")])

        #expect(notifier.announcedModels.isEmpty)
    }

    @Test func test_discovery_baseline_survivesRelaunch() async {
        await discover(makeMonitor(), [catalog("claude", "opus")])
        await discover(makeMonitor(), [catalog("claude", "opus", "fable")])

        let relaunched = makeMonitor()
        await discover(relaunched, [catalog("claude", "opus", "fable")])

        #expect(notifier.announcedModels == [["fable"]])
        #expect(relaunched.newModels.map(\.name) == ["FABLE"])
    }

    @Test func test_discovery_modelAlreadyAdded_isNotNews() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus")])
        bridge.addedModels = [.init(provider: "claude", model: "fable")]

        await discover(monitor, [catalog("claude", "opus", "fable", "sonnet")])
        #expect(notifier.announcedModels == [["sonnet"]])
        bridge.addedModels.insert(.init(provider: "claude", model: "sonnet"))
        await monitor.check(at: .distantPast)

        #expect(monitor.newModels.isEmpty)
    }

    @Test func test_discovery_dismissedOrWithdrawnModel_leavesThePanel() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus")])
        await discover(monitor, [catalog("claude", "opus", "fable")])

        await discover(monitor, [catalog("claude", "opus", "sonnet")])
        #expect(monitor.newModels.map(\.id.model) == ["sonnet"])
        monitor.dismissNewModels()
        await discover(monitor, [catalog("claude", "opus", "sonnet")])

        #expect(monitor.newModels.isEmpty)
    }

    @Test func test_discovery_repeatedChecks_waitForTheInterval() async {
        let monitor = makeMonitor()
        let start = Date(timeIntervalSince1970: 0)

        for hours in [0, 1, 5] { await monitor.check(at: start.addingTimeInterval(Double(hours) * 3600)) }
        #expect(bridge.catalogCallCount == 1)
        await monitor.check(at: start.addingTimeInterval(6 * 3600))

        #expect(bridge.catalogCallCount == 2)
    }

    @Test func test_health_bridgeThatIsNotRunning_isAnnouncedAsStopped() async {
        await check(makeMonitor(), [.notRunning, .notRunning, .notRunning])

        #expect(notifier.notices == [.stopped])
    }

    @Test func test_connection_lostTwiceInARow_isAnnouncedOnceUntilItReturns() async {
        bridge.isCodexConnected = false
        await check(makeMonitor(), [.responding])
        #expect(notifier.notices.isEmpty)
        let monitor = makeMonitor()
        await check(monitor, [.responding, .responding, .responding])
        #expect(notifier.notices == [.disconnected])

        bridge.isCodexConnected = true
        await check(makeMonitor(), [.responding])

        #expect(notifier.withdrawn == [.disconnected])
        #expect(!monitor.isUnresponsive)
    }

    @Test func test_connection_unknownOrBridgeNotAnswering_isNotAnnounced() async {
        let monitor = makeMonitor()
        bridge.isCodexConnected = nil
        await check(monitor, [.responding, .responding])
        bridge.isCodexConnected = false
        await check(monitor, [.responding, .unresponsive, .responding, .notExpected, .responding])

        #expect(notifier.notices.isEmpty)
    }

    @Test func test_signIn_accountWithModelsInCodex_isAnnouncedOnceUntilItAnswers() async {
        bridge.addedModels = [.init(provider: "claude", model: "opus")]
        bridge.stubbedProblems = [
            AccountProblem(provider: "claude", reason: .signedOut),
            AccountProblem(provider: "grok", reason: .signedOut),
        ]
        await discover(makeMonitor(), [])
        let relaunched = makeMonitor()
        await discover(relaunched, [])
        #expect(notifier.notices == [.signIn(accounts: ["Claude Code"])])

        bridge.stubbedProblems = []
        await discover(relaunched, [catalog("claude", "opus")])
        #expect(notifier.withdrawn == [.signIn])
        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .signedOut)]
        await discover(relaunched, [])

        #expect(notifier.notices.count == 2)
    }

    @Test func test_signIn_refusedOrFailedCheck_isNotMarkedAsAnnounced() async {
        bridge.addedModels = [.init(provider: "claude", model: "opus")]
        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .failed)]
        let monitor = makeMonitor()
        await discover(monitor, [])
        #expect(notifier.notices.isEmpty)

        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .signedOut)]
        notifier.stubbedDelivery = false
        await discover(monitor, [])
        notifier.stubbedDelivery = true
        await monitor.check(at: .distantPast)

        #expect(notifier.notices.count == 2)
    }

    @Test func test_catalogs_providerThatStopsAnswering_keepsItsLastCatalog() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus"), catalog("grok", "grok-5")])

        await discover(monitor, [catalog("claude", "opus", "fable")])

        #expect(monitor.catalogs == [catalog("grok", "grok-5"), catalog("claude", "opus", "fable")])
    }

    @Test func test_discoverNow_result_tellsWhetherAProviderAnswered() async {
        let monitor = makeMonitor()
        bridge.stubbedCatalogs = [catalog("claude", "opus")]
        #expect(await monitor.discoverNow())

        bridge.stubbedCatalogs = []
        #expect(await !monitor.discoverNow())
        bridge.stubbedCatalogs = nil
        #expect(await !monitor.discoverNow())

        #expect(!monitor.isDiscovering)
        #expect(monitor.catalogs == [catalog("claude", "opus")])
    }

    @Test func test_discoverNow_oneAccount_asksOnlyThatAccount() async {
        let monitor = makeMonitor()
        bridge.stubbedCatalogs = [catalog("openrouter", "vendor/model")]

        let answered = await monitor.discoverNow(account: "openrouter-work")

        #expect(answered)
        #expect(bridge.receivedAccounts == ["openrouter-work"])
    }

    @Test func test_forgetAccounts_notListedAnymore_dropsTheirNewModels() async {
        let monitor = makeMonitor()
        let work = { (models: [String]) in
            ModelCatalog(provider: "claude", connection: "claude-work", models: models.map { .init(model: $0, name: $0) })
        }
        await discover(monitor, [catalog("claude", "opus"), work(["opus"])])
        await discover(monitor, [catalog("claude", "opus", "fable"), work(["opus", "sonnet"])])
        #expect(monitor.newModels.map(\.id.model) == ["fable", "sonnet"])

        monitor.forgetAccounts(notIn: ["claude"])

        #expect(monitor.newModels.map(\.id.model) == ["fable"])
        #expect(monitor.catalogs.map(\.account) == ["claude"])
    }

    @Test func test_forgetAccounts_statusWithoutItsConfiguration_forgetsNothing() async {
        let monitor = makeMonitor()
        let work = { (models: [String]) in
            ModelCatalog(provider: "claude", connection: "claude-work", models: models.map { .init(model: $0, name: $0) })
        }
        await discover(monitor, [work(["opus"])])
        await discover(monitor, [work(["opus", "sonnet"])])
        let unreadable = BridgeSnapshot(
            state: "running",
            port: nil,
            pid: nil,
            revision: nil,
            uptimeSeconds: nil,
            enabled: true,
            verifiable: true,
            modelsError: "Could not read config.json.",
            models: [],
            connections: []
        )

        monitor.forgetAccounts(missingFrom: unreadable)

        #expect(monitor.newModels.map(\.id.model) == ["sonnet"])
    }

    @Test func test_discoverNow_duringAnotherDiscovery_doesNotLaunchProvidersAgain() async {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        bridge.duringDiscovery = { await suspension.hold() }
        let first = Task { await monitor.discoverNow() }
        await suspension.reached()

        let second = await monitor.discoverNow()
        suspension.release()
        _ = await first.value

        #expect(!second)
        #expect(bridge.catalogCallCount == 1)
    }

    @Test func test_forgetAccounts_defaultLoginRemoved_forgetsItsNewModels() async {
        let monitor = makeMonitor()
        let login = { (models: [String]) in
            ModelCatalog(provider: "claude", models: models.map { .init(model: $0, name: $0) })
        }
        await discover(monitor, [login(["opus"])])
        await discover(monitor, [login(["opus", "sonnet"])])
        #expect(monitor.newModels.map(\.id.model) == ["sonnet"])
        let removed = BridgeSnapshot(
            state: "running",
            port: nil,
            pid: nil,
            revision: nil,
            uptimeSeconds: nil,
            enabled: true,
            verifiable: true,
            modelsError: nil,
            models: [],
            connections: [],
            removedLogins: ["claude"]
        )

        monitor.forgetAccounts(missingFrom: removed)

        #expect(monitor.newModels.isEmpty)
    }

    @Test func test_forget_duringADiscovery_dropsThatAccountsResults() async {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        bridge.stubbedCatalogs = [ModelCatalog(provider: "claude", connection: "claude-work", models: [.init(model: "opus", name: "opus")])]
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.discoverNow() }
        await suspension.reached()

        monitor.forget("claude-work")
        suspension.release()
        _ = await discovery.value

        #expect(monitor.catalogs.isEmpty)
        #expect(monitor.accountStates["claude-work"] == nil)
    }

    @Test func test_forgetAccounts_removedDuringItsFirstDiscovery_dropsItsModels() async {
        let monitor = makeMonitor()
        let status = { (accounts: [String]) in
            BridgeSnapshot(
                state: "running",
                port: nil,
                pid: nil,
                revision: nil,
                uptimeSeconds: nil,
                enabled: true,
                verifiable: true,
                modelsError: nil,
                models: [],
                connections: accounts.map {
                    BridgeConnection(id: $0, provider: "claude", name: "Work", method: "cli", billing: "subscription")
                }
            )
        }
        monitor.forgetAccounts(missingFrom: status(["claude-work"]))
        let suspension = MockSuspension()
        bridge.stubbedCatalogs = [ModelCatalog(provider: "claude", connection: "claude-work", models: [.init(model: "opus", name: "opus")])]
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.discoverNow() }
        await suspension.reached()

        let forgotten = monitor.forgetAccounts(missingFrom: status([]))
        suspension.release()
        _ = await discovery.value

        #expect(forgotten == ["claude-work"])
        #expect(monitor.catalogs.isEmpty)
    }

    /// A status with one account that names its own models.
    private func bedrock(naming models: [String]) -> BridgeSnapshot {
        var connection = BridgeConnection(
            id: "bedrock",
            provider: "bedrock",
            name: "Bedrock",
            method: "api",
            billing: "metered"
        )
        connection.modelNames = models
        return BridgeSnapshot(
            state: "running",
            port: nil,
            pid: nil,
            revision: nil,
            uptimeSeconds: nil,
            enabled: true,
            verifiable: true,
            modelsError: nil,
            models: [],
            connections: [connection]
        )
    }

    /// Reports Claude and Grok, both with models in Codex, as signed out.
    private func signOutBoth() {
        bridge.addedModels = [.init(provider: "claude", model: "opus"), .init(provider: "grok", model: "grok-5")]
        bridge.stubbedProblems = [
            AccountProblem(provider: "claude", reason: .signedOut),
            AccountProblem(provider: "grok", reason: .signedOut),
        ]
    }

    @Test func test_signIn_oneOfTwoAnswers_isReplacedByOneThatNamesTheOther() async {
        signOutBoth()
        let monitor = makeMonitor()
        await discover(monitor, [])
        #expect(notifier.notices == [.signIn(accounts: ["Claude Code", "Grok"])])
        bridge.stubbedProblems = [AccountProblem(provider: "grok", reason: .signedOut)]

        await discover(monitor, [catalog("claude", "opus")])

        #expect(notifier.withdrawn == [.signIn])
        #expect(notifier.notices.last == .signIn(accounts: ["Grok"]))
        #expect(notifier.notices.count == 2)
    }

    @Test func test_signIn_accountRemoved_isTakenBack() async {
        signOutBoth()
        bridge.stubbedProblems.removeLast()
        let monitor = makeMonitor()
        await discover(monitor, [])

        monitor.forget("claude")

        #expect(notifier.withdrawn == [.signIn])
    }

    @Test func test_signIn_anotherAccountSignsOut_namesBoth() async {
        signOutBoth()
        let grok = bridge.stubbedProblems.removeLast()
        let monitor = makeMonitor()
        await discover(monitor, [catalog("grok", "grok-5")])
        bridge.stubbedProblems.append(grok)

        await discover(monitor, [])

        #expect(notifier.notices.last == .signIn(accounts: ["Claude Code", "Grok"]))
    }

    @Test func test_signIn_accountRemovedDuringDelivery_isTakenBackAndNamesTheOther() async {
        signOutBoth()
        let monitor = makeMonitor()
        notifier.duringDelivery = { monitor.forget("claude") }
        await discover(monitor, [])
        notifier.duringDelivery = {}
        #expect(notifier.withdrawn == [.signIn, .signIn], "once at the removal, and once macOS has the notification")

        bridge.stubbedProblems.removeFirst()
        await discover(monitor, [])

        #expect(notifier.notices.last == .signIn(accounts: ["Grok"]))
    }

    @Test func test_checkChangedAccount_duringADiscovery_dropsTheOldResultAndChecksAgain() async {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        bridge.stubbedCatalogs = []
        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .signedOut)]
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.discoverNow() }
        await suspension.reached()

        var states: [AccountState] = []
        let observation = monitor.$accountStates.sink { states += [$0["claude"]].compactMap { $0 } }
        await monitor.checkChangedAccount("claude")
        #expect(bridge.receivedAccounts == [nil], "the check waits")
        bridge.duringDiscovery = { [bridge, catalog = catalog("claude", "opus")] in
            bridge.stubbedCatalogs = [catalog]
            bridge.stubbedProblems = []
        }
        suspension.release()
        _ = await discovery.value
        while bridge.catalogCallCount < 2 || monitor.isDiscovering { await Task.yield() }

        #expect(bridge.receivedAccounts == [nil, "claude"])
        #expect(monitor.accountStates["claude"] == .signedIn)
        #expect(!states.contains(.signedOut), "the old key's answer does not count")
        observation.cancel()
    }

    @Test func test_checkChangedAccount_changedAgainDuringItsCheck_isCheckedOnceMore() async {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        bridge.stubbedCatalogs = [catalog("claude", "opus")]
        bridge.duringDiscovery = { await suspension.hold() }
        let first = Task { await monitor.checkChangedAccount("claude") }
        await suspension.reached()
        bridge.duringDiscovery = {}

        await monitor.checkChangedAccount("claude")
        suspension.release()
        await first.value

        #expect(bridge.receivedAccounts == ["claude", "claude"])
        #expect(monitor.accountStates["claude"] == .signedIn)
    }

    @Test func test_checkChangedAccount_removedWhileItWaits_isNotChecked() async {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.discoverNow() }
        await suspension.reached()
        bridge.duringDiscovery = {}
        await monitor.checkChangedAccount("claude-work")

        monitor.forget("claude-work")
        suspension.release()
        _ = await discovery.value
        for _ in 0..<20 { await Task.yield() }

        #expect(bridge.receivedAccounts == [nil])
        #expect(monitor.accountStates["claude-work"] == nil)
    }

    @Test func test_checkChangedAccount_bridgeBusy_isCheckedByTheNextPeriodicCheck() async {
        let monitor = makeMonitor()
        bridge.stubbedCatalogs = nil
        await monitor.checkChangedAccount("claude")
        #expect(monitor.accountStates["claude"] == nil)
        bridge.stubbedCatalogs = [catalog("claude", "opus")]

        await monitor.check()
        await monitor.check()

        #expect(bridge.receivedAccounts == ["claude", "claude", nil])
        #expect(monitor.accountStates["claude"] == .signedIn)
    }

    @Test func test_checkChangedAccount_modelNamesChanged_dropsTheOthersAtOnce() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("claude", "opus")])
        await discover(monitor, [catalog("claude", "opus", "fable", "sonnet")])
        #expect(monitor.newModels.map(\.id.model) == ["fable", "sonnet"])
        bridge.stubbedCatalogs = []
        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .failed)]

        await monitor.checkChangedAccount(
            "claude",
            modelNames: ["opus", "sonnet"]
        )

        #expect(monitor.catalogs.flatMap(\.models).map(\.model) == ["opus", "sonnet"])
        #expect(monitor.newModels.map(\.id.model) == ["sonnet"])
    }

    @Test func test_checkAccount_whileAChangedOneWaits_answersForIt() async {
        let monitor = makeMonitor()
        bridge.stubbedCatalogs = nil
        await monitor.checkChangedAccount("claude")
        bridge.stubbedCatalogs = [catalog("claude", "opus")]

        #expect(await monitor.checkAccount("claude") == .signedIn)
        for _ in 0..<20 { await Task.yield() }

        #expect(bridge.receivedAccounts == ["claude", "claude"])
    }

    @Test func test_answerCount_onlyAnsweredChecks_areCounted() async {
        let monitor = makeMonitor()
        bridge.stubbedCatalogs = nil
        _ = await monitor.checkAccount("claude")
        #expect(monitor.answerCount(of: "claude") == 0)

        bridge.stubbedCatalogs = [catalog("claude", "opus")]
        _ = await monitor.checkAccount("claude")
        bridge.stubbedCatalogs = []
        bridge.stubbedProblems = [AccountProblem(provider: "claude", reason: .signedOut)]
        _ = await monitor.discoverNow()

        #expect(monitor.answerCount(of: "claude") == 2)
    }

    @Test func test_forgetAccounts_modelNamesChangedInTerminal_dropsTheDismissedOnes() async {
        let monitor = makeMonitor()
        await discover(monitor, [catalog("bedrock", "a")])
        await discover(monitor, [catalog("bedrock", "a", "b", "c")])
        monitor.dismissNewModels()
        let relaunched = makeMonitor()
        #expect(relaunched.offeredModels.map(\.id.model) == ["b", "c"])

        relaunched.forgetAccounts(missingFrom: bedrock(naming: ["a", "c"]))

        #expect(relaunched.offeredModels.map(\.id.model) == ["c"])
    }

    @Test func test_forgetAccounts_modelNamesChangedDuringADiscovery_dropsItsResult() async {
        let monitor = makeMonitor()
        monitor.forgetAccounts(missingFrom: bedrock(naming: ["a", "b"]))
        bridge.stubbedCatalogs = [catalog("bedrock", "a", "b")]
        let suspension = MockSuspension()
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.checkAccount("bedrock") }
        await suspension.reached()
        bridge.duringDiscovery = {}

        monitor.forgetAccounts(missingFrom: bedrock(naming: ["a"]))
        suspension.release()
        #expect(await discovery.value == nil)
        #expect(monitor.offeredModels.isEmpty)
        bridge.stubbedCatalogs = [catalog("bedrock", "a")]
        monitor.forgetAccounts(missingFrom: bedrock(naming: ["a"]))
        _ = await monitor.checkAccount("bedrock")

        #expect(monitor.offeredModels.map(\.id.model) == ["a"])
    }
}
