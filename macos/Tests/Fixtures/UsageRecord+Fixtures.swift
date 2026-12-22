import Foundation

extension UsageRoute {
    /// One route's counts on one day. Only the counts a test names differ from an idle subscription route.
    static func fixture(
        provider: String = "claude",
        connection: String = "claude",
        name: String = "Opus",
        billing: String = "subscription",
        input: Int = 0,
        output: Int = 0,
        cacheRead: Int = 0,
        cacheWrite: Int = 0,
        cost: Double = 0,
        turns: Int = 1,
        unpriced: Int = 0,
        withoutUsage: Int = 0,
        failed: Int = 0
    ) -> UsageRoute {
        UsageRoute(
            provider: provider,
            connection: connection,
            model: name.lowercased(),
            name: name,
            billing: billing,
            turns: turns,
            failed: failed,
            incomplete: 0,
            withoutUsage: withoutUsage,
            input: input,
            output: output,
            cacheRead: cacheRead,
            cacheWrite: cacheWrite,
            cost: cost,
            unpriced: unpriced
        )
    }
}

extension Calendar {
    /// A Gregorian calendar in UTC, so day boundaries do not depend on the Mac running the tests.
    static var fixture: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }
}

extension Date {
    /// Noon in UTC on a day, such as `Date.fixture("2026-12-22")`.
    static func fixture(_ day: String) -> Date {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        return Calendar.fixture.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))!
    }
}
