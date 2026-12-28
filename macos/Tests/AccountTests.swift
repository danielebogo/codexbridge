import Foundation
import Testing

// Failure modes:
// - An offline provider presented as signed out, or a sign-in that is never noticed
// - An account the user turned off that still warns, or offers models
// - News about models of an account that was removed
// - A failure that hides the reason the user needs
// - A check of one account that postpones the regular discovery, or runs beside it
// - A failed check, or one that does not mention the account, that leaves it shown as connected
// - An API account sent to a Terminal sign-in
// - An account of another server that signs in again to the provider's own one, or after a restart to a third
// - A balance read that ends after its account was removed, in Terminal or by a cancelled Add Provider
// - A removal that closes another account the user opened meanwhile
// - A removed account left selected in the Models filter
// - A dismissed API model that leaves the list because its catalog was read before the app restarted
@MainActor
struct AccountTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    /// Services over the fixture.
    private let services: AppServices

    init() async throws {
        fixture = try BridgeControllerFixture()
        fixture.connections = ["claude", "claude-work"]
        fixture.catalog = ["opus", "fable"]
        services = AppServices.isolated(bridge: fixture.makeController())
        await services.bridge.refresh()
    }

    /// The account with the given identifier.
    private func account(_ id: String) throws -> BridgeConnection {
        try #require(services.bridge.connections.first { $0.id == id })
    }

    @Test func test_checkAccount_signedOutThenIn_updatesOnlyThatAccount() async {
        fixture.signedOutAccounts = ["claude-work"]
        #expect(await services.monitor.checkAccount("claude-work") == .signedOut)
        #expect(services.signedOutAccounts.map(\.id) == ["claude-work"])
        #expect(services.monitor.accountStates["claude"] == nil)

        fixture.signedOutAccounts = []
        #expect(await services.monitor.checkAccount("claude-work") == .signedIn)

        #expect(services.signedOutAccounts.isEmpty)
        #expect(services.offeredModels.map(\.id.account) == ["claude-work", "claude-work"])
    }

    @Test func test_decode_unknownReason_isNotASignOut() throws {
        let report = #"{"catalogs":[],"problems":[{"provider":"grok","reason":"rateLimited"},{"provider":"claude","connection":"work","reason":"signedOut"}]}"#

        let problems = try JSONDecoder().decode(ModelCatalog.Report.self, from: Data(report.utf8)).problems

        #expect(problems?.map(\.reason) == [.failed, .signedOut])
        #expect(problems?.map(\.account) == ["grok", "work"])
    }

    @Test func test_setEnabled_offAndOn_silencesTheAccountMeanwhile() async throws {
        fixture.signedOutAccounts = ["claude-work"]
        _ = await services.monitor.checkAccount("claude")
        _ = await services.monitor.checkAccount("claude-work")

        for id in ["claude", "claude-work"] {
            await services.bridge.setEnabled(
                false,
                of: try account(id)
            )
        }
        #expect(services.signedOutAccounts.isEmpty)
        #expect(services.offeredModels.isEmpty)
        #expect(try !services.bridge.isEnabled(account("claude")))

        await services.bridge.setEnabled(
            true,
            of: try account("claude-work")
        )
        #expect(services.signedOutAccounts.map(\.id) == ["claude-work"])
        #expect(fixture.accountCommands == [["disable", "claude"], ["disable", "claude-work"], ["enable", "claude-work"]])
    }

    @Test func test_setEnabled_failure_showsTheReasonAndTheRealState() async throws {
        fixture.commandExitCode = 1
        fixture.failureText = "warning\nAnother command is changing the bridge models. Try again."

        await services.bridge.setEnabled(
            false,
            of: try account("claude")
        )

        #expect(services.bridge.issue == "Another command is changing the bridge models. Try again.")
        #expect(try services.bridge.isEnabled(account("claude")))
    }

    @Test func test_remove_account_forgetsItsModelsAndState() async throws {
        _ = await services.monitor.checkAccount("claude-work")

        #expect(await services.remove(try account("claude-work")))

        #expect(services.bridge.connections.map(\.id) == ["claude"])
        #expect(services.offeredModels.isEmpty)
        #expect(services.monitor.accountStates.isEmpty)
    }

    @Test func test_remove_anotherAccountOpenedMeanwhile_staysOpen() async throws {
        fixture.connections = ["claude", "claude-work", "openrouter-work"]
        await services.bridge.refresh()
        services.navigation.connection = "openrouter-work"

        #expect(await services.remove(try account("claude-work")))

        #expect(services.navigation.connection == "openrouter-work")
    }

    @Test func test_remove_openedAccount_closesIt() async throws {
        services.navigation.connection = "claude-work"

        #expect(await services.remove(try account("claude-work")))

        #expect(services.navigation.connection == nil)
    }

    @Test func test_remove_accountChosenInTheModelsFilter_clearsTheFilter() async throws {
        services.navigation.modelFilter.account = "claude-work"

        #expect(await services.remove(try account("claude-work")))

        #expect(services.navigation.modelFilter.account == nil)
    }

    @Test func test_forgetAccounts_removedInTerminal_clearsTheModelsFilter() async throws {
        fixture.connections = ["claude", "claude-work"]
        await services.bridge.refresh()
        await services.forgetAccounts(missingFrom: try #require(services.bridge.snapshot))
        services.navigation.modelFilter.account = "claude-work"
        fixture.connections = ["claude"]
        await services.bridge.refresh()

        await services.forgetAccounts(missingFrom: try #require(services.bridge.snapshot))

        #expect(services.navigation.modelFilter.account == nil)
    }

    @Test func test_checkAccount_beforeTheFirstDiscovery_doesNotPostponeIt() async {
        let bridge = MockBridgeMonitoring()
        let monitor = BridgeMonitor(
            bridge: bridge,
            notifier: MockBridgeNotifying(),
            defaults: MockUserDefaults()
        )

        _ = await monitor.checkAccount("claude")
        await monitor.check()

        #expect(bridge.receivedAccounts == ["claude", nil])
    }

    @Test func test_checkAccount_duringADiscovery_provesNothing() async {
        let bridge = MockBridgeMonitoring()
        let monitor = BridgeMonitor(
            bridge: bridge,
            notifier: MockBridgeNotifying(),
            defaults: MockUserDefaults()
        )
        let suspension = MockSuspension()
        bridge.duringDiscovery = { await suspension.hold() }
        let discovery = Task { await monitor.discoverNow() }
        await suspension.reached()

        let state = await monitor.checkAccount("claude")
        suspension.release()
        _ = await discovery.value

        #expect(state == nil)
        #expect(bridge.receivedAccounts == [nil])
    }

    @Test func test_signIn_accountOfAnotherHost_keepsItAcrossSignInsAndLaunches() throws {
        var scripts: [String] = []
        func signIn() -> AccountSignIn {
            AccountSignIn(
                bridge: services.bridge,
                monitor: services.monitor,
                open: {
                    scripts.append((try? String(contentsOf: $0, encoding: .utf8)) ?? "")
                    try? FileManager.default.removeItem(at: $0)
                    return true
                }
            )
        }

        let first = signIn()
        first.start("copilot-acme", host: "acme.ghe.com")
        first.start("copilot-acme")
        first.stop("copilot-acme")
        let relaunched = signIn()
        relaunched.start("copilot-acme")
        relaunched.stop("copilot-acme")

        #expect(scripts.count == 3)
        #expect(scripts.allSatisfy { $0.contains("acme.ghe.com") })
    }

    @Test func test_signIn_loginTheCommandTiedToAnotherHost_opensNothingAndExplains() throws {
        var isOpened = false
        let signIn = AccountSignIn(
            bridge: services.bridge,
            monitor: services.monitor,
            open: { _ in
                isOpened = true
                return true
            }
        )
        let folder = services.bridge.bridgeHome.appendingPathComponent("sign-in-hosts")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("acme.ghe.com".utf8).write(to: folder.appendingPathComponent("copilot-work"))

        signIn.start("copilot-work", host: "other.ghe.com")

        #expect(!isOpened)
        #expect(signIn.waiting.isEmpty)
        #expect(signIn.issue(of: "copilot-work") == "This login signs in to acme.ghe.com. Add a separate login for other.ghe.com.")
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["copilot-work"], "no draft stays behind")
    }

    @Test func test_summary_eachState_saysWhatToDo() throws {
        let work = try account("claude-work")
        func text(_ state: AccountState?, paused: Int = 0) -> String {
            AccountSummary.text(
                for: work,
                state: state,
                pausedModels: paused,
                isKeyUnproved: false
            )
        }

        #expect(text(nil) == "Claude Code, separate login")
        #expect(text(.signedIn) == "Signed in · Claude Code, separate login")
        #expect(text(.signedOut) == "Not signed in")
        #expect(text(.signedOut, paused: 1) == "Not signed in · 1 model paused")
        #expect(text(.failed).hasPrefix("Could not check the sign-in"))
    }

    @Test func test_summary_pausedAccount_saysTheBudgetPausedIt() {
        let router = BridgeConnection(
            id: "openrouter-work",
            provider: "openrouter",
            name: "Work",
            method: "api",
            billing: "credits",
            enabled: false,
            hasKey: true,
            paused: true
        )

        let text = AccountSummary.text(
            for: router,
            state: .signedIn,
            pausedModels: 0,
            isKeyUnproved: true
        )

        #expect(text == "Paused by the monthly budget · API key saved")
    }

    @Test func test_summary_apiAccount_talksAboutItsKey() {
        var router = BridgeConnection(
            id: "openrouter-work",
            provider: "openrouter",
            name: "Work",
            method: "api",
            billing: "credits",
            enabled: true,
            hasKey: true
        )
        func text(_ state: AccountState?, paused: Int = 0) -> String {
            AccountSummary.text(
                for: router,
                state: state,
                pausedModels: paused,
                isKeyUnproved: false
            )
        }

        #expect(text(nil) == "API key saved")
        #expect(text(.signedIn) == "Connected · API key saved")
        #expect(text(.signedOut) == "API key refused")
        #expect(text(.signedOut, paused: 2) == "API key refused · 2 models paused")
        #expect(text(.failed) == "Could not reach it · API key saved")
        router.hasKey = false
        #expect(text(.signedOut) == "No API key")
        #expect(router.methodName == "API key")
    }

    @Test func test_summary_keyThatCouldNotBeProved_neverSaysConnected() {
        let groq = BridgeConnection(
            id: "groq-work",
            provider: "groq",
            name: "Work",
            method: "api",
            billing: "metered",
            enabled: true,
            hasKey: true
        )

        let text = AccountSummary.text(
            for: groq,
            state: .signedIn,
            pausedModels: 0,
            isKeyUnproved: true
        )

        #expect(text == "API key saved, not verified")
    }

    @Test func test_isKeyUnproved_afterACheck_followsTheLastAnswer() async throws {
        fixture.connections = ["claude", "deepseek-deepseek"]
        fixture.unprovedKeys = ["deepseek-deepseek"]
        await services.bridge.refresh()

        _ = await services.monitor.checkAccount("deepseek-deepseek")
        #expect(services.monitor.isKeyUnproved(of: "deepseek-deepseek"))

        fixture.unprovedKeys = []
        _ = await services.monitor.checkAccount("deepseek-deepseek")
        #expect(!services.monitor.isKeyUnproved(of: "deepseek-deepseek"))
    }

    @Test func test_summary_toolWithAnApiKey_talksAboutItsKeyAndItsTool() {
        let claude = BridgeConnection(
            id: "claude-claude-api",
            provider: "claude",
            name: "Claude API",
            method: "cli",
            billing: "metered",
            enabled: true,
            hasKey: true,
            auth: "apiKey"
        )

        #expect(claude.usesApiKey)
        #expect(claude.knownMethod == .api)
        #expect(claude.methodName == "API key, through Claude Code")
        #expect(AccountSummary.login(of: claude) == "API key saved")
    }

    @Test func test_checkAccount_failedAfterASuccessfulOne_isNoLongerSignedIn() async {
        #expect(await services.monitor.checkAccount("claude-work") == .signedIn)
        fixture.failingChecks = ["claude-work"]

        let state = await services.monitor.checkAccount("claude-work")

        #expect(state == .failed)
        #expect(services.monitor.accountStates["claude-work"] == .failed)
    }

    @Test func test_signInStart_apiAccount_opensNoTerminal() async {
        fixture.connections = ["claude", "openrouter-work"]
        await services.bridge.refresh()

        services.signIn.start("openrouter-work")

        #expect(services.signIn.waiting.isEmpty)
        #expect(services.signIn.issue(of: "openrouter-work") == "openrouter-work uses an API key, not a sign-in. Replace its key in Providers.")
    }

    @Test func test_checkAccount_reportWithoutTheAccount_isNoLongerSignedIn() async {
        #expect(await services.monitor.checkAccount("claude-work") == .signedIn)
        fixture.unlistedChecks = ["claude-work"]

        let state = await services.monitor.checkAccount("claude-work")

        #expect(state == .failed)
    }

    @Test func test_forgetAccounts_removedInTerminalDuringACreditRead_dropsItsBalance() async throws {
        fixture.connections = ["claude", "openrouter-work"]
        await services.bridge.refresh()
        let listed = try #require(services.bridge.snapshot)
        await services.forgetAccounts(missingFrom: listed)
        fixture.creditsAnswer = .init(exitCode: 0, text: #"{"credits":[{"account":"openrouter-work","currency":"USD","remaining":1}]}"#)
        let suspension = MockSuspension()
        fixture.beforeAnswer = { arguments in if arguments.last == "credits" { await suspension.hold() } }
        let read = Task { await services.alerts.refreshCredits() }
        await suspension.reached()
        fixture.connections = ["claude"]
        await services.bridge.refresh()
        let removed = try #require(services.bridge.snapshot)

        await services.forgetAccounts(missingFrom: removed)
        suspension.release()
        await read.value

        #expect(services.alerts.credits.isEmpty)
    }

    @Test func test_cancel_afterATestDuringACreditRead_dropsItsBalance() async throws {
        let flow = AddProviderFlow(services: services)
        await flow.choose(.fixture("openrouter"))
        flow.apiKey = "sk-test-key"
        await flow.connectApi()
        let created = try #require(flow.account)
        fixture.creditsAnswer = .init(exitCode: 0, text: #"{"credits":[{"account":"\#(created)","currency":"USD","remaining":1}]}"#)
        let suspension = MockSuspension()
        fixture.beforeAnswer = { arguments in if arguments.last == "credits" { await suspension.hold() } }
        let read = Task { await services.alerts.refreshCredits() }
        await suspension.reached()

        let ended = await flow.cancel()
        suspension.release()
        await read.value

        #expect(ended)
        #expect(services.alerts.credits.isEmpty)
    }

    @Test func test_checkAccount_provedKey_endsItsRefusal() async {
        fixture.connections = ["openrouter-work"]
        await services.alerts.observe([ProviderProblem(connection: "openrouter-work", kind: .auth, lastAt: 1)])

        _ = await services.monitor.checkAccount("openrouter-work")
        for _ in 0..<20 where !services.alerts.problems.isEmpty { await Task.yield() }

        #expect(services.alerts.problems.isEmpty)
    }

    @Test func test_checkAccount_unprovedKey_keepsItsRefusal() async {
        fixture.connections = ["openrouter-work"]
        fixture.unprovedKeys = ["openrouter-work"]
        await services.alerts.observe([ProviderProblem(connection: "openrouter-work", kind: .auth, lastAt: 1)])

        _ = await services.monitor.checkAccount("openrouter-work")
        for _ in 0..<20 { await Task.yield() }

        #expect(services.alerts.problems == ["openrouter-work": .auth])
    }

    @Test func test_dismissNewModels_withoutACatalog_staysOffered() {
        let defaults = MockUserDefaults()
        let vision = ModelCatalog.Entry(model: "vision", name: "Vision", images: true)
        var history = ModelHistory()
        _ = history.record([ModelCatalog(provider: "claude", models: [.init(model: "opus", name: "Opus")])], added: [])
        _ = history.record([ModelCatalog(provider: "claude", models: [.init(model: "opus", name: "Opus"), vision])], added: [])
        defaults.set(try? JSONEncoder().encode(history), forKey: "modelHistory")
        let monitor = BridgeMonitor(
            bridge: MockBridgeMonitoring(),
            notifier: MockBridgeNotifying(),
            defaults: defaults
        )
        #expect(monitor.newModels.map(\.offer) == [vision])

        monitor.dismissNewModels()

        #expect(monitor.newModels.isEmpty)
        #expect(monitor.offeredModels.map(\.offer) == [vision])
        monitor.forget("claude")
        #expect(monitor.offeredModels.isEmpty)
    }

    @Test func test_offeredModelsOfAccount_turnedOff_areNotCounted() async throws {
        _ = await services.monitor.checkAccount("claude-work")
        #expect(services.offeredModels(of: "claude-work") == ["opus", "fable"])
        fixture.disabledAccounts = ["claude-work"]

        await services.bridge.refresh()

        #expect(services.offeredModels(of: "claude-work").isEmpty)
    }
}
