import Foundation

/// Reads the bridge's usage record and keeps the monthly budget.
///
/// It announces each budget threshold once a month, and when the user chose so, turns off the paid accounts once
/// the limit is reached. The record itself is never changed here.
@MainActor
final class UsageMonitor: ObservableObject {
    /// Seconds between unattended reads while the app runs. Reading is cheap, but a budget needs no faster checks.
    static let interval: TimeInterval = 600

    /// The last record read, or nil before the first successful read.
    @Published private(set) var record: UsageRecord?

    /// Why the last read failed, or nil after a successful one.
    @Published private(set) var issue: String?

    /// The budget, saved for the next launch whenever it changes.
    ///
    /// A new limit has thresholds of its own, so they can be announced again this month.
    @Published var budget: UsageBudget {
        didSet {
            if oldValue.monthlyLimit != budget.monthlyLimit { defaults.removeObject(forKey: Self.announcedKey) }
            saveBudget()
        }
    }

    /// Reads the record from the bridge.
    private let read: () async -> Result<UsageRecord, UsageReadError>

    /// Announces thresholds.
    private let notifier: BridgeNotifying

    /// Keeps the budget and the thresholds already announced.
    private let defaults: UserDefaults

    /// Turns off the metered and credit accounts.
    private let pausePaidAccounts: () async -> Void

    /// The current moment.
    private let now: () -> Date

    /// Decides where days and months start.
    private let calendar: Calendar

    /// Reads again while the app runs.
    private var timer: Timer?

    /// Stores the monthly limit.
    private static let limitKey = "usageMonthlyLimit"

    /// Stores whether the limit pauses paid accounts.
    private static let pauseKey = "usagePausesPaidAccounts"

    /// Stores the month and the highest threshold announced in it, such as `2026-12:80`.
    private static let announcedKey = "usageAnnouncedThreshold"

    /// Restores the saved budget without reading anything yet.
    init(
        read: @escaping () async -> Result<UsageRecord, UsageReadError>,
        notifier: BridgeNotifying,
        defaults: UserDefaults = .standard,
        pausePaidAccounts: @escaping () async -> Void,
        now: @escaping () -> Date = Date.init,
        calendar: Calendar = .current
    ) {
        self.read = read
        self.notifier = notifier
        self.defaults = defaults
        self.pausePaidAccounts = pausePaidAccounts
        self.now = now
        self.calendar = calendar
        budget = UsageBudget(
            monthlyLimit: (defaults.object(forKey: Self.limitKey) as? NSNumber)?.doubleValue,
            pausesPaidAccounts: defaults.object(forKey: Self.pauseKey) as? Bool ?? false
        )
    }

    /// Dollars the paid routes cost since the first of the month.
    var monthSpent: Double {
        guard let record else { return 0 }
        return summary(
            of: record,
            period: .thisMonth,
            filter: .all
        ).totals.cost
    }

    /// Adds up the last record for the Usage page.
    func summary(
        period: UsagePeriod,
        filter: UsageFilter
    ) -> UsageSummary? {
        record.map {
            summary(
                of: $0,
                period: period,
                filter: filter
            )
        }
    }

    /// Reads now and every few minutes while the app runs.
    func start() {
        guard timer == nil else { return }
        Task { await refresh() }
        let timer = Timer(timeInterval: Self.interval, repeats: true) { [weak self] _ in
            Task { await self?.refresh() }
        }
        timer.tolerance = 60
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    /// Stops unattended reads.
    func stop() {
        timer?.invalidate()
        timer = nil
    }

    /// Reads the record, keeping the last one when it cannot be read, then checks the budget.
    func refresh() async {
        switch await read() {
        case .success(let record):
            self.record = record
            issue = nil
            await checkBudget()
        case .failure(let error):
            issue = error.message
        }
    }

    /// Announces the highest threshold reached this month, unless it already was.
    private func checkBudget() async {
        let spent = monthSpent
        guard let percent = budget.reachedPercent(spent: spent), let limit = budget.monthlyLimit else { return }
        let month = calendar.dateComponents([.year, .month], from: now())
        let key = String(format: "%04d-%02d", month.year ?? 0, month.month ?? 0)
        let announced = (defaults.string(forKey: Self.announcedKey) ?? "").split(separator: ":")
        if announced.count == 2, announced[0] == key, let previous = Int(announced[1]), previous >= percent { return }
        // Saved first, so a slow notification or pause cannot be repeated by the next read.
        defaults.set("\(key):\(percent)", forKey: Self.announcedKey)
        let pauses = percent == 100 && budget.pausesPaidAccounts
        if pauses { await pausePaidAccounts() }
        _ = await notifier.notify(.budget) {
            .budget(
                percent: percent,
                spent: spent,
                limit: limit,
                paused: pauses
            )
        }
    }

    /// Adds up a record with this monitor's clock and calendar.
    private func summary(
        of record: UsageRecord,
        period: UsagePeriod,
        filter: UsageFilter
    ) -> UsageSummary {
        UsageSummary(
            record: record,
            period: period,
            filter: filter,
            now: now(),
            calendar: calendar
        )
    }

    /// Saves the budget for the next launch.
    private func saveBudget() {
        if let limit = budget.monthlyLimit {
            defaults.set(NSNumber(value: limit), forKey: Self.limitKey)
        } else {
            defaults.removeObject(forKey: Self.limitKey)
        }
        defaults.set(budget.pausesPaidAccounts, forKey: Self.pauseKey)
    }
}
