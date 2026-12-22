import Foundation

/// The days the Usage page adds up, always ending with today.
enum UsagePeriod: String, CaseIterable, Identifiable {
    /// Today only.
    case today = "Today"

    /// Today and the six days before it.
    case sevenDays = "7 Days"

    /// Today and the 29 days before it.
    case thirtyDays = "30 Days"

    /// From the first of the month, which is also the budget's period.
    case thisMonth = "This Month"

    /// The period itself, which is unique.
    var id: Self { self }

    /// The whole local days the period covers, from the start of the first to the end of today.
    func interval(
        endingAt now: Date,
        calendar: Calendar
    ) -> DateInterval {
        let today = calendar.startOfDay(for: now)
        let end = calendar.date(byAdding: .day, value: 1, to: today) ?? today
        let start: Date
        switch self {
        case .today: start = today
        case .sevenDays: start = calendar.date(byAdding: .day, value: -6, to: today) ?? today
        case .thirtyDays: start = calendar.date(byAdding: .day, value: -29, to: today) ?? today
        case .thisMonth: start = calendar.dateInterval(of: .month, for: now)?.start ?? today
        }
        return DateInterval(start: start, end: end)
    }

    /// What to compare with, in words such as `previous 30 days`.
    var comparison: String {
        switch self {
        case .today: return "yesterday"
        case .sevenDays: return "previous 7 days"
        case .thirtyDays: return "previous 30 days"
        case .thisMonth: return "the same days last month"
        }
    }
}
