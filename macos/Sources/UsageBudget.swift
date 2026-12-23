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

    /// The precision at which spending is compared with the limit: a billionth of a dollar. It is finer than any
    /// price, so costs below a cent still count, and coarser than the rounding errors of adding many costs up.
    static let comparisonPrecision = 1e-9

    /// The smallest limit: one cent, the smallest amount the Usage page shows.
    static let minimumLimit = 0.01

    /// A limit entered or restored, or nil for no budget when it is missing, not finite or below `minimumLimit`.
    ///
    /// A smaller limit would round to zero at `comparisonPrecision` and count as reached with nothing spent.
    static func limit(from value: Double?) -> Double? {
        guard let value, value.isFinite, value >= minimumLimit else { return nil }
        return value
    }

    /// The highest threshold that a month's spending reached, or nil below the first one or without a budget.
    ///
    /// Both amounts are rounded to `comparisonPrecision` first, so ten costs of $0.10 reach a $1 limit.
    func reachedPercent(spent: Double) -> Int? {
        guard let monthlyLimit = Self.limit(from: monthlyLimit) else { return nil }
        let units = { (dollars: Double) in (dollars / Self.comparisonPrecision).rounded() }
        return Self.thresholds.last { units(spent) >= units(monthlyLimit * Double($0) / 100) }
    }
}
