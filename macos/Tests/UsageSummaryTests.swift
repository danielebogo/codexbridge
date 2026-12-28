import Foundation
import Testing

// Failure modes:
// - Days outside the period counted, or the period ending a day early
// - Days without turns missing from the chart, which then stretches the bars
// - A comparison with an empty previous period shown as an infinite rise
// - A filter that leaves other providers, accounts or models in the totals
// - Subscription routes given a cost, or unpriced and unreported turns hidden
// - A record from another day format that crashes instead of being skipped
// - A chart that starts at the first day with turns instead of the first of the period
struct UsageSummaryTests {
    private let now = Date.fixture("2026-12-22")

    private let opus = UsageRoute.fixture(name: "Opus", input: 100, output: 10, cacheRead: 50, cacheWrite: 5)

    private let router = UsageRoute.fixture(provider: "openrouter", connection: "openrouter-work", name: "Nemotron", billing: "credits", input: 1000, output: 100, cost: 0.5)

    private func summary(
        _ days: [String: [String: UsageRoute]],
        period: UsagePeriod = .sevenDays,
        filter: UsageFilter = .all
    ) -> UsageSummary {
        UsageSummary(
            record: UsageRecord(days: days),
            period: period,
            filter: filter,
            now: now,
            calendar: .fixture
        )
    }

    @Test func test_summary_sevenDays_countsOnlyTheDaysInThePeriod() {
        let result = summary([
            "2026-12-22": ["opus": opus],
            "2026-12-16": ["opus": opus],
            "2026-12-15": ["opus": opus],
            "not-a-day": ["opus": opus],
        ])

        #expect(result.totals.input == 200)
        #expect(result.totals.cacheRead == 100)
        #expect(result.totals.tokens == 330)
        #expect(result.days.count == 7)
        #expect(result.days.first?.date == Calendar.fixture.startOfDay(for: .fixture("2026-12-16")))
        #expect(result.days.last?.input == 100)
        #expect(result.days.dropLast().dropFirst().allSatisfy { $0.tokens == 0 })
    }

    @Test func test_summary_previousPeriod_givesTheChange() {
        let result = summary([
            "2026-12-22": ["opus": opus, "router": router],
            "2026-12-10": ["opus": opus],
        ])

        #expect(result.previous.input == 100)
        #expect(result.change(\.input) == 10)
        #expect(summary(["2026-12-22": ["opus": opus]]).change(\.input) == nil)
    }

    @Test func test_summary_thisMonth_startsOnTheFirst() {
        let result = summary(
            [
                "2026-12-01": ["opus": opus],
                "2026-11-30": ["opus": opus],
            ],
            period: .thisMonth
        )

        #expect(result.totals.input == 100)
        #expect(result.days.count == 22)
    }

    @Test func test_summary_filters_keepOnlyTheChosenRoutes() {
        let days = ["2026-12-22": ["opus": opus, "router": router]]

        #expect(summary(days, filter: .provider("openrouter")).totals.input == 1000)
        #expect(summary(days, filter: .account("claude")).totals.input == 100)
        #expect(summary(days, filter: .model("router")).totals.cost == 0.5)
    }

    @Test func test_summary_accounts_areSortedByTokensWithTheirBilling() {
        let result = summary([
            "2026-12-22": ["opus": opus, "router": router],
            "2026-12-21": ["router-2": .fixture(provider: "openrouter", connection: "openrouter-work", name: "Other", billing: "credits", input: 1, cost: 0.25, unpriced: 1)],
        ])

        #expect(result.accounts.map(\.connection) == ["openrouter-work", "claude"])
        #expect(result.accounts[0].cost == 0.75)
        #expect(result.accounts[0].unpriced == 1)
        #expect(result.accounts[0].billing == "credits")
        #expect(result.accounts[1].cost == 0)
    }

    @Test func test_summary_models_countTheirUnpricedRequests() {
        let unpriced = UsageRoute.fixture(provider: "custom", connection: "custom-lab", name: "Lab", billing: "metered", input: 10, unpriced: 2)

        let result = summary(["2026-12-22": ["lab": unpriced]])

        #expect(result.models.first?.unpriced == 2)
        #expect(result.models.first?.cost == 0)
    }

    @Test func test_summary_models_listTheTopFourByTokens() {
        var routes: [String: UsageRoute] = [:]
        for index in 1...5 { routes["model-\(index)"] = .fixture(name: "Model \(index)", input: index * 10) }

        let result = summary(["2026-12-22": routes])

        #expect(result.models.map(\.name) == ["Model 5", "Model 4", "Model 3", "Model 2"])
    }

    @Test func test_summary_missingData_isCountedApart() {
        let result = summary([
            "2026-12-22": [
                "router": .fixture(provider: "openrouter", connection: "openrouter-work", name: "Free", billing: "credits", unpriced: 2, withoutUsage: 1, failed: 3),
            ],
        ])

        #expect(result.totals.unpriced == 2)
        #expect(result.totals.withoutUsage == 1)
        #expect(result.totals.failed == 3)
    }

    @Test func test_summary_cacheHitRate_comparesReadsWithAllInput() {
        let result = summary(["2026-12-22": ["opus": .fixture(input: 20, cacheRead: 60, cacheWrite: 20)]])

        #expect(result.totals.cacheHitRate == 0.6)
        #expect(summary([:]).totals.cacheHitRate == nil)
    }

    @Test func test_summary_interval_coversTheWholePeriod() {
        let result = summary(["2026-12-20": ["opus": opus]])

        #expect(result.interval.start == result.days.first?.date)
        #expect(result.interval.end == Calendar.fixture.startOfDay(for: .fixture("2026-12-23")))
    }
}
