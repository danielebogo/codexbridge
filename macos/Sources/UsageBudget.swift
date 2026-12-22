/// A monthly spending limit for metered and credit routes, and what happens when it is reached.
///
/// Subscription and free routes never count against it, because they add no cost.
struct UsageBudget: Equatable {
    /// The shares of the limit that are announced, in percent.
    static let thresholds = [50, 80, 100]

    /// Dollars a calendar month may cost, or nil when there is no budget.
    var monthlyLimit: Double?

    /// Whether reaching the limit turns off the metered and credit accounts, until the user turns them on again.
    var pausesPaidAccounts = false

    /// The highest threshold that a month's spending reached, or nil below the first one or without a budget.
    func reachedPercent(spent: Double) -> Int? {
        guard let monthlyLimit, monthlyLimit > 0 else { return nil }
        return Self.thresholds.last { spent >= monthlyLimit * Double($0) / 100 }
    }
}
