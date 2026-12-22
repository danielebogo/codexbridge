import Foundation
import Testing

// Failure modes:
// - A threshold announced again at every refresh, or never again in a new month
// - Several thresholds crossed at once and each announced
// - Subscription or free usage counted against the budget
// - A budget reached with the pause chosen, and paid accounts left on, or turned off again and again
// - An unreadable record that empties the Usage page or crashes instead of explaining
// - A budget that is lost when the app restarts
// - A pause that failed and is never tried again this month
// - A limit changed during a pause, and reached at once, that never pauses
// - A pause that starts after the user raised the limit or chose to be notified only
// - A pause queued at the end of a month that runs in the next one
// - Spending that adds up to the limit in floating point, short of it by a rounding error
@MainActor
struct UsageMonitorTests {
    private let notifier = MockBridgeNotifying()

    private let defaults = MockUserDefaults()

    /// What the next read returns.
    private final class Source {
        var result: Result<UsageRecord, UsageReadError> = .success(UsageRecord(days: [:]))
        var now = Date.fixture("2026-12-22")
        var pauses = 0
        var pauseSucceeds = true
        var duringPause: () -> Void = {}
        var beforePause: () -> Void = {}
    }

    private let source = Source()

    private func makeMonitor() -> UsageMonitor {
        UsageMonitor(
            read: { [source] in source.result },
            notifier: notifier,
            defaults: defaults,
            pausePaidAccounts: { [source] isStillDue in
                source.beforePause()
                guard isStillDue() else { return false }
                source.pauses += 1
                source.duringPause()
                return source.pauseSucceeds
            },
            now: { [source] in source.now },
            calendar: .fixture
        )
    }

    private func spend(
        _ dollars: Double,
        on day: String = "2026-12-22"
    ) {
        source.result = .success(UsageRecord(days: [
            day: [
                "router": .fixture(provider: "openrouter", connection: "openrouter-work", name: "Nemotron", billing: "credits", input: 10, cost: dollars),
                "opus": .fixture(input: 1_000_000),
            ],
        ]))
    }

    @Test func test_refresh_crossingThresholds_announcesEachOnceAMonth() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60)

        spend(31)
        await monitor.refresh()
        await monitor.refresh()
        spend(59)
        await monitor.refresh()
        source.now = .fixture("2027-01-02")
        spend(31, on: "2027-01-02")
        await monitor.refresh()

        #expect(notifier.notices == [
            .budget(percent: 50, spent: 31, limit: 60, paused: false),
            .budget(percent: 80, spent: 59, limit: 60, paused: false),
            .budget(percent: 50, spent: 31, limit: 60, paused: false),
        ])
    }

    @Test func test_refresh_severalThresholdsAtOnce_announcesTheHighest() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60)
        spend(61)

        await monitor.refresh()

        #expect(notifier.notices == [.budget(percent: 100, spent: 61, limit: 60, paused: false)])
        #expect(source.pauses == 0)
    }

    @Test func test_refresh_budgetReachedWithPause_turnsOffPaidAccountsOnce() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60, pausesPaidAccounts: true)
        spend(60)

        await monitor.refresh()
        await monitor.refresh()

        #expect(source.pauses == 1)
        #expect(notifier.notices == [.budget(percent: 100, spent: 60, limit: 60, paused: true)])
    }

    @Test func test_refresh_pauseFails_triesAgainAtTheNextRead() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60, pausesPaidAccounts: true)
        spend(60)
        source.pauseSucceeds = false
        await monitor.refresh()

        source.pauseSucceeds = true
        await monitor.refresh()
        await monitor.refresh()

        #expect(source.pauses == 2)
        #expect(notifier.notices == [
            .budget(percent: 100, spent: 60, limit: 60, paused: false),
            .budget(percent: 100, spent: 60, limit: 60, paused: true),
        ])
    }

    @Test func test_refresh_limitChangedDuringThePause_pausesForTheNewLimit() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60, pausesPaidAccounts: true)
        spend(60)
        source.duringPause = { monitor.budget = UsageBudget(monthlyLimit: 50, pausesPaidAccounts: true) }
        await monitor.refresh()
        source.duringPause = {}

        await monitor.refresh()

        #expect(source.pauses == 2)
        #expect(notifier.notices.last == .budget(percent: 100, spent: 60, limit: 50, paused: true))
    }

    @Test(arguments: ["raisedLimit", "notifyOnly"])
    func test_refresh_budgetChangedBeforeThePauseStarts_pausesNothing(change: String) async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60, pausesPaidAccounts: true)
        spend(60)
        source.beforePause = {
            monitor.budget = change == "raisedLimit"
                ? UsageBudget(monthlyLimit: 100, pausesPaidAccounts: true)
                : UsageBudget(monthlyLimit: 60, pausesPaidAccounts: false)
        }

        await monitor.refresh()

        #expect(source.pauses == 0)
    }

    @Test func test_refresh_withoutBudget_announcesNothing() async {
        let monitor = makeMonitor()
        spend(500)

        await monitor.refresh()

        #expect(notifier.notices.isEmpty)
        #expect(monitor.monthSpent == 500)
    }

    @Test func test_refresh_unreadableRecord_keepsTheLastOneAndExplains() async {
        let monitor = makeMonitor()
        spend(5)
        await monitor.refresh()
        source.result = .failure(UsageReadError(message: "The usage record could not be read."))

        await monitor.refresh()

        #expect(monitor.record != nil)
        #expect(monitor.issue == "The usage record could not be read.")
    }

    @Test func test_budget_isKeptForTheNextLaunch() {
        let monitor = makeMonitor()

        monitor.budget = UsageBudget(monthlyLimit: 42.5, pausesPaidAccounts: true)

        #expect(makeMonitor().budget == UsageBudget(monthlyLimit: 42.5, pausesPaidAccounts: true))
    }

    @Test func test_budget_reachedPercent_isTheHighestThreshold() {
        let budget = UsageBudget(monthlyLimit: 100)

        #expect(budget.reachedPercent(spent: 49.99) == nil)
        #expect(budget.reachedPercent(spent: 80) == 80)
        #expect(budget.reachedPercent(spent: 150) == 100)
        #expect(UsageBudget(monthlyLimit: nil).reachedPercent(spent: 150) == nil)
    }

    @Test func test_budget_newLimit_announcesItsThresholdsAgain() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60)
        spend(61)
        await monitor.refresh()

        monitor.budget = UsageBudget(monthlyLimit: 100)
        await monitor.refresh()

        #expect(notifier.notices.last == .budget(percent: 50, spent: 61, limit: 100, paused: false))
    }

    @Test func test_budgetNotice_paused_explainsHowToTurnThemOn() {
        let notice = BridgeNotice.budget(percent: 100, spent: 60.5, limit: 60, paused: true)

        #expect(notice.title == "Monthly budget reached")
        #expect(notice.body == "$60.50 of $60.00 this month on metered and credit routes. Their accounts are paused, with the chats that use them, until you turn them on in Providers.")
        #expect(notice.destination == .usage)
    }

    @Test func test_refresh_monthEndedBeforeThePauseStarts_pausesNothing() async {
        let monitor = makeMonitor()
        monitor.budget = UsageBudget(monthlyLimit: 60, pausesPaidAccounts: true)
        source.now = .fixture("2026-12-31")
        spend(60, on: "2026-12-31")
        source.beforePause = { [source] in source.now = .fixture("2027-01-01") }

        await monitor.refresh()

        #expect(source.pauses == 0)
        #expect(notifier.notices.isEmpty)
    }

    @Test func test_budget_reachedPercent_tenDimesOnADollar_reachTheLimit() {
        let budget = UsageBudget(monthlyLimit: 1)
        let spent = (0..<10).reduce(0.0) { sum, _ in sum + 0.1 }

        let percent = budget.reachedPercent(spent: spent)

        #expect(spent < 1)
        #expect(percent == 100)
    }
}
