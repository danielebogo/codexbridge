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
            if oldValue.monthlyLimit != budget.monthlyLimit {
                budgetRevision += 1
                defaults.removeObject(forKey: Self.announcedKey)
                defaults.removeObject(forKey: Self.pausedKey)
                defaults.removeObject(forKey: Self.unannouncedPauseKey)
            }
            saveBudget()
        }
    }

    /// Reads the record from the bridge.
    private let read: () async -> Result<UsageRecord, UsageReadError>

    /// Announces thresholds.
    private let notifier: BridgeNotifying

    /// Keeps the budget and the thresholds already announced.
    private let defaults: UserDefaults

    /// Pauses the metered and credit accounts, and returns whether every one of them is paused.
    private let pausePaidAccounts: (() -> Bool) async -> Bool

    /// The current moment.
    private let now: () -> Date

    /// Decides where days and months start: the Gregorian calendar in the local time zone, as the bridge writes
    /// its days, whatever calendar the system shows.
    let calendar: Calendar

    /// Reads again while the app runs.
    private var timer: Timer?

    /// Whether the budget is being checked, so that a read meanwhile neither pauses nor announces anything twice.
    private var isCheckingBudget = false

    /// Whether a record was read since the last check of the budget started.
    private var needsBudgetCheck = false

    /// Counts the changes of the limit, so that a pause that outlived its limit is not recorded for the new one.
    private var budgetRevision = 0

    /// Numbers the reads in the order they start.
    private var readCount = 0

    /// Only a successful read supersedes an earlier record that might require a budget pause.
    private var appliedRead = 0

    /// Keeps a newer failure visible when an earlier successful read supplies the last known spending.
    private var failedRead = 0

    /// Stores the monthly limit.
    private static let limitKey = "usageMonthlyLimit"

    /// Stores whether the limit pauses paid accounts.
    private static let pauseKey = "usagePausesPaidAccounts"

    /// Stores the month and the highest threshold announced in it, such as `2026-12:80`.
    private static let announcedKey = "usageAnnouncedThreshold"

    /// Stores the month in which every paid account was paused, such as `2026-12`.
    private static let pausedKey = "usagePausedMonth"

    /// Stores the month of a pause no notification has told the user about yet, such as `2026-12`.
    private static let unannouncedPauseKey = "usageUnannouncedPauseMonth"

    /// Restores the saved budget without reading anything yet.
    init(
        read: @escaping () async -> Result<UsageRecord, UsageReadError>,
        notifier: BridgeNotifying,
        defaults: UserDefaults = .standard,
        pausePaidAccounts: @escaping (() -> Bool) async -> Bool,
        now: @escaping () -> Date = Date.init,
        calendar: Calendar = .bridgeDays
    ) {
        self.read = read
        self.notifier = notifier
        self.defaults = defaults
        self.pausePaidAccounts = pausePaidAccounts
        self.now = now
        self.calendar = calendar
        budget = UsageBudget(
            monthlyLimit: UsageBudget.limit(from: (defaults.object(forKey: Self.limitKey) as? NSNumber)?.doubleValue),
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

    /// The current month as it is saved with the announced threshold and the pause, such as `2026-12`.
    private var monthKey: String {
        let month = calendar.dateComponents([.year, .month], from: now())
        return String(format: "%04d-%02d", month.year ?? 0, month.month ?? 0)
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
    ///
    /// The budget is checked in a task of the monitor's own, so a caller that is cancelled meanwhile, such as the
    /// Usage page closing, cannot stop a pause halfway.
    func refresh() async {
        readCount += 1
        let number = readCount
        let result = await read()
        guard number > appliedRead else { return }
        switch result {
        case .success(let record):
            appliedRead = number
            self.record = record
            if number > failedRead { issue = nil }
            await Task { await checkBudget() }.value
        case .failure(let error):
            guard !Task.isCancelled, number > failedRead else { return }
            failedRead = number
            issue = error.message
        }
    }

    /// Checks the budget, one check at a time.
    ///
    /// A read that ends during a check makes it run once more, so that a slow pause or notification is neither
    /// repeated nor left with older spending.
    private func checkBudget() async {
        needsBudgetCheck = true
        if isCheckingBudget { return }
        isCheckingBudget = true
        defer { isCheckingBudget = false }
        while needsBudgetCheck {
            needsBudgetCheck = false
            await enforceBudget()
        }
    }

    /// Announces the highest threshold reached this month, unless it already was, and pauses the paid accounts
    /// when the budget is reached and the user chose so.
    ///
    /// A pause that failed is tried again at the next read, and announced once it succeeds. A notification macOS did
    /// not accept is tried again too.
    private func enforceBudget() async {
        guard let percent = budget.reachedPercent(spent: monthSpent) else { return }
        let key = monthKey
        let revision = budgetRevision
        if percent == 100 && budget.pausesPaidAccounts && defaults.string(forKey: Self.pausedKey) != key {
            // Checked again once nothing else runs: the user may have raised the limit or stopped the pause meanwhile,
            // or a new month may have started with nothing spent.
            let paused = await pausePaidAccounts {
                revision == self.budgetRevision
                    && self.budget.pausesPaidAccounts
                    && self.monthKey == key
                    && self.budget.reachedPercent(spent: self.monthSpent) == 100
            }
            // A new limit has thresholds of its own: the next read checks it.
            if revision != budgetRevision { return }
            if paused {
                defaults.set(key, forKey: Self.pausedKey)
                defaults.set(key, forKey: Self.unannouncedPauseKey)
            }
        }
        let isPauseUnannounced = defaults.string(forKey: Self.unannouncedPauseKey) == key
        if isAnnounced(percent, in: key) && !isPauseUnannounced { return }
        // Described when macOS is ready: the limit, the month or the spending may have changed by then.
        let isCurrent = { revision == self.budgetRevision && self.monthKey == key }
        let accepted = await notifier.notify(.budget) {
            guard isCurrent(), let limit = budget.monthlyLimit, budget.reachedPercent(spent: monthSpent) == percent else { return nil }
            return .budget(
                percent: percent,
                spent: monthSpent,
                limit: limit,
                paused: isPauseUnannounced
            )
        }
        guard accepted, isCurrent() else { return }
        defaults.set("\(key):\(percent)", forKey: Self.announcedKey)
        if isPauseUnannounced { defaults.removeObject(forKey: Self.unannouncedPauseKey) }
    }

    /// Whether a threshold, or a higher one, was announced in a month such as `2026-12`.
    private func isAnnounced(
        _ percent: Int,
        in month: String
    ) -> Bool {
        let announced = (defaults.string(forKey: Self.announcedKey) ?? "").split(separator: ":")
        return announced.count == 2 && announced[0] == month && (Int(announced[1]) ?? 0) >= percent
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
