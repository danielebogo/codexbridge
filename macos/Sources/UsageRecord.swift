import Foundation

/// The bridge's usage record, as printed by `app-state.js usage`.
struct UsageRecord: Decodable, Equatable {
    /// One route on one day.
    struct Entry: Equatable {
        /// The start of the local day.
        let day: Date

        /// The route's slug, which stays the same when it is renamed.
        let slug: String

        /// What it used.
        let route: UsageRoute
    }

    /// Routes by slug, by local day such as `2026-12-22`.
    let days: [String: [String: UsageRoute]]

    /// Every route on every day. A day the app cannot read is left out rather than guessed.
    func entries(calendar: Calendar) -> [Entry] {
        days.flatMap { day, routes -> [Entry] in
            let parts = day.split(separator: "-").compactMap { Int($0) }
            guard
                parts.count == 3,
                let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
            else {
                return []
            }
            return routes.map {
                Entry(
                    day: date,
                    slug: $0.key,
                    route: $0.value
                )
            }
        }
    }
}
