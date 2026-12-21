import Foundation

/// How long the service has been running, in at most two units.
enum Uptime {
    /// Describes a number of seconds, such as `3h 12m`.
    static func text(_ seconds: Int) -> String {
        let format = DateComponentsFormatter()
        format.allowedUnits = [.day, .hour, .minute, .second]
        format.unitsStyle = .abbreviated
        format.maximumUnitCount = 2
        return format.string(from: TimeInterval(seconds)) ?? "\(seconds)s"
    }
}
