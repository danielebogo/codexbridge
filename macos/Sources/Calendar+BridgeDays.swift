import Foundation

extension Calendar {
    /// The calendar of the bridge's usage days: Gregorian, in the local time zone.
    ///
    /// The bridge writes days such as `2026-12-23` in that calendar, so reading them in the system's calendar, such
    /// as the Buddhist one, would place them in another year.
    static var bridgeDays: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }
}
