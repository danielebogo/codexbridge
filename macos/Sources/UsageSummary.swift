import Foundation

/// What the Usage page shows for one period and filter, worked out from the bridge's record.
struct UsageSummary {
    /// Tokens, cost and missing data added up.
    struct Totals: Equatable {
        /// Prompt tokens read without a cache.
        var input = 0

        /// Generated tokens.
        var output = 0

        /// Prompt tokens read from a cache.
        var cacheRead = 0

        /// Prompt tokens written to a cache.
        var cacheWrite = 0

        /// Dollars that paid routes cost. Subscription and free routes add nothing.
        var cost = 0.0

        /// Requests that ended.
        var turns = 0

        /// Paid requests whose cost is unknown.
        var unpriced = 0

        /// Requests whose provider did not say what they used.
        var withoutUsage = 0

        /// Requests that failed or were cancelled.
        var failed = 0

        /// Every token, read, written or generated.
        var tokens: Int { input + output + cacheRead + cacheWrite }

        /// The share of prompt tokens read from a cache, or nil before any prompt.
        var cacheHitRate: Double? {
            let prompt = input + cacheRead + cacheWrite
            return prompt == 0 ? nil : Double(cacheRead) / Double(prompt)
        }

        /// Adds one route on one day.
        mutating func add(_ route: UsageRoute) {
            input += route.input
            output += route.output
            cacheRead += route.cacheRead
            cacheWrite += route.cacheWrite
            cost += route.cost
            turns += route.turns
            unpriced += route.unpriced
            withoutUsage += route.withoutUsage
            failed += route.failed + route.incomplete
        }
    }

    /// One day of the chart.
    struct Day: Equatable, Identifiable {
        /// The start of the local day.
        let date: Date

        /// Prompt tokens read without a cache.
        var input = 0

        /// Generated tokens.
        var output = 0

        /// Prompt tokens read from a cache.
        var cacheRead = 0

        /// Prompt tokens written to a cache.
        var cacheWrite = 0

        /// Every token on the day.
        var tokens: Int { input + output + cacheRead + cacheWrite }

        /// The day itself, which is unique in a chart.
        var id: Date { date }
    }

    /// One account in the period.
    struct Account: Equatable, Identifiable {
        /// The account's identifier.
        let connection: String

        /// The provider it belongs to.
        let provider: String

        /// Who pays for it when it last ran.
        var billing: String

        /// Every token it used.
        var tokens = 0

        /// Dollars it cost, for paid accounts.
        var cost = 0.0

        /// Paid requests whose cost is unknown.
        var unpriced = 0

        /// The account itself, which is unique.
        var id: String { connection }
    }

    /// One route in the period.
    struct Model: Equatable, Identifiable {
        /// The route's slug.
        let slug: String

        /// Its name in Codex when it last ran.
        var name: String

        /// The account it uses.
        let connection: String

        /// Who pays for it when it last ran.
        var billing: String

        /// Every token it used.
        var tokens = 0

        /// Dollars it cost, for paid routes.
        var cost = 0.0

        /// Paid requests whose cost is unknown, so that `cost` is not mistaken for the whole amount.
        var unpriced = 0

        /// The route itself, which is unique.
        var id: String { slug }
    }

    /// The whole days of the period.
    let interval: DateInterval

    /// The period and filter added up.
    let totals: Totals

    /// The period before, for comparison.
    let previous: Totals

    /// Every day of the period in order, including days without turns.
    let days: [Day]

    /// Accounts, most tokens first.
    let accounts: [Account]

    /// The four routes with the most tokens.
    let models: [Model]

    /// Adds up the record for a period ending today and the routes the filter keeps.
    init(
        record: UsageRecord,
        period: UsagePeriod,
        filter: UsageFilter,
        now: Date,
        calendar: Calendar
    ) {
        let interval = period.interval(endingAt: now, calendar: calendar)
        self.interval = interval
        let entries = record.entries(calendar: calendar).filter(filter.includes)
        let current = entries.filter { interval.contains($0.day) && $0.day < interval.end }
        let earlier = Self.previous(of: interval, period: period, calendar: calendar)

        totals = current.reduce(into: Totals()) { $0.add($1.route) }
        previous = entries.filter { earlier.contains($0.day) && $0.day < earlier.end }.reduce(into: Totals()) { $0.add($1.route) }
        days = Self.days(in: interval, from: current, calendar: calendar)

        var accounts: [String: Account] = [:]
        var models: [String: Model] = [:]
        for entry in current.sorted(by: { $0.day < $1.day }) {
            let route = entry.route
            let tokens = route.input + route.output + route.cacheRead + route.cacheWrite
            accounts[route.connection, default: Account(connection: route.connection, provider: route.provider, billing: route.billing)].billing = route.billing
            accounts[route.connection]?.tokens += tokens
            accounts[route.connection]?.cost += route.cost
            accounts[route.connection]?.unpriced += route.unpriced
            models[entry.slug, default: Model(slug: entry.slug, name: route.name, connection: route.connection, billing: route.billing)].name = route.name
            models[entry.slug]?.billing = route.billing
            models[entry.slug]?.tokens += tokens
            models[entry.slug]?.cost += route.cost
            models[entry.slug]?.unpriced += route.unpriced
        }
        self.accounts = accounts.values.sorted { ($0.tokens, $1.connection) > ($1.tokens, $0.connection) }
        self.models = Array(models.values.sorted { ($0.tokens, $1.slug) > ($1.tokens, $0.slug) }.prefix(4))
    }

    /// How much a count changed since the previous period, as a fraction such as 0.12, or nil when there is nothing to compare with.
    func change(_ count: KeyPath<Totals, Int>) -> Double? {
        let before = previous[keyPath: count]
        if before == 0 { return nil }
        return Double(totals[keyPath: count] - before) / Double(before)
    }

    /// The days to compare with: the same days of last month for this month, otherwise as many days just before.
    private static func previous(
        of interval: DateInterval,
        period: UsagePeriod,
        calendar: Calendar
    ) -> DateInterval {
        let length = calendar.dateComponents([.day], from: interval.start, to: interval.end).day ?? 0
        if period == .thisMonth, let start = calendar.date(byAdding: .month, value: -1, to: interval.start) {
            let end = calendar.date(byAdding: .day, value: length, to: start) ?? start
            return DateInterval(start: start, end: min(end, interval.start))
        }
        let start = calendar.date(byAdding: .day, value: -length, to: interval.start) ?? interval.start
        return DateInterval(start: start, end: interval.start)
    }

    /// One entry per day of the period, so days without turns keep their place in the chart.
    private static func days(
        in interval: DateInterval,
        from entries: [UsageRecord.Entry],
        calendar: Calendar
    ) -> [Day] {
        var days: [Date: Day] = [:]
        var day = interval.start
        while day < interval.end {
            days[day] = Day(date: day)
            guard let next = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            day = next
        }
        for entry in entries {
            days[entry.day]?.input += entry.route.input
            days[entry.day]?.output += entry.route.output
            days[entry.day]?.cacheRead += entry.route.cacheRead
            days[entry.day]?.cacheWrite += entry.route.cacheWrite
        }
        return days.values.sorted { $0.date < $1.date }
    }
}
