import Foundation

/// Tells the user when an API account stops answering or runs low on credit.
///
/// Each problem and each low balance is announced once, and again only after the account recovers. Several affected
/// accounts are named in one notification, which replaces the one before. It is withdrawn once no account is affected.
@MainActor
final class ProviderAlerts: ObservableObject {
    /// Seconds between credit reads while the app runs. Balances change slowly and each read reaches the provider.
    static let interval: TimeInterval = 600

    /// Dollars below which a balance counts as low, until the user chooses another amount.
    static let defaultThreshold = 5.0

    /// The problem of each affected account, by identifier.
    @Published private(set) var problems: [String: ProviderProblem.Kind] = [:]

    /// The last balance read for each prepaid account, by identifier.
    @Published private(set) var credits: [String: ProviderCredit] = [:]

    /// Dollars below which a balance is announced, saved for the next launch.
    @Published var lowCreditThreshold: Double {
        didSet { defaults.set(NSNumber(value: lowCreditThreshold), forKey: Self.thresholdKey) }
    }

    /// Reads the balances of the prepaid accounts.
    private let readCredits: () async -> [ProviderCredit]?

    /// Announces problems and low balances.
    private let notifier: BridgeNotifying

    /// Keeps the threshold.
    private let defaults: UserDefaults

    /// The name the user knows an account by.
    private let accountName: @MainActor (String) -> String

    /// Accounts whose low balance was announced and has not recovered.
    private var lowAccounts: Set<String> = []

    /// Reads balances again while the app runs.
    private var timer: Timer?

    /// Counts the replaced keys and the removed accounts, so that a read that started before one is dropped.
    private var creditGeneration = 0

    /// Stores the threshold.
    private static let thresholdKey = "lowCreditThreshold"

    /// Restores the saved threshold without reading anything yet.
    init(
        readCredits: @escaping () async -> [ProviderCredit]?,
        notifier: BridgeNotifying,
        defaults: UserDefaults = .standard,
        accountName: @escaping @MainActor (String) -> String
    ) {
        self.readCredits = readCredits
        self.notifier = notifier
        self.defaults = defaults
        self.accountName = accountName
        lowCreditThreshold = (defaults.object(forKey: Self.thresholdKey) as? NSNumber)?.doubleValue ?? Self.defaultThreshold
    }

    /// Reads balances now and every few minutes while the app runs.
    func start() {
        guard timer == nil else { return }
        Task { await refreshCredits() }
        let timer = Timer(timeInterval: Self.interval, repeats: true) { [weak self] _ in
            Task { await self?.refreshCredits() }
        }
        timer.tolerance = 60
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    /// Stops reading balances.
    func stop() {
        timer?.invalidate()
        timer = nil
    }

    /// Takes the problems from a bridge status and announces the ones that are new.
    ///
    /// Any change in the affected accounts or their problems replaces the notification, so it never names an account
    /// that recovered.
    func observe(_ reported: [ProviderProblem]) async {
        let previous = problems
        problems = Dictionary(reported.map { ($0.connection, $0.kind) }) { first, _ in first }
        if problems == previous { return }
        if problems.isEmpty {
            notifier.withdraw(.providerProblem)
            return
        }
        // Described when macOS is ready, so the notification names the accounts affected by then.
        _ = await notifier.notify(.providerProblem) { problemNotice() }
    }

    /// The notification for the accounts that have a problem now, or nil when none has one.
    private func problemNotice() -> BridgeNotice? {
        let affected = problems.keys.sorted { accountName($0) < accountName($1) }
        if affected.count == 1, let account = affected.first, let kind = problems[account] {
            return .providerProblem(
                account: accountName(account),
                kind: kind
            )
        }
        return affected.isEmpty ? nil : .providerProblems(accounts: affected.map(accountName))
    }

    /// Reads the balances and announces the ones that fell below the threshold.
    ///
    /// An OpenRouter key counts with what is left under its spending cap when that is lower. A balance that could
    /// not be read, or one in another currency, is shown as such and announced neither way. When nothing could be
    /// read, what was known stays, so a failed read never withdraws an alert, and a balance or a key cap that could
    /// not be read keeps the last one known. A read that a key replacement overtook is dropped.
    func refreshCredits() async {
        let started = creditGeneration
        guard let fetched = await readCredits(), started == creditGeneration else { return }
        let read = fetched.map { $0.keepingLastKnown(of: credits[$0.account]) }
        credits = Dictionary(read.map { ($0.account, $0) }) { first, _ in first }
        let previous = lowAccounts
        for credit in read {
            // Only dollars are compared with the threshold, which is set in dollars.
            guard let left = credit.dollarsLeft else { continue }
            if left.amount >= lowCreditThreshold {
                lowAccounts.remove(credit.account)
            } else {
                lowAccounts.insert(credit.account)
            }
        }
        lowAccounts.formIntersection(read.map(\.account))
        if lowAccounts == previous { return }
        if lowAccounts.isEmpty {
            notifier.withdraw(.lowCredit)
            return
        }
        // Described when macOS is ready, so the notification names the accounts that are low by then.
        _ = await notifier.notify(.lowCredit) { lowCreditNotice() }
    }

    /// Forgets the balance and the alert of an account whose key was replaced, then reads the balances again.
    ///
    /// The old key's cap and balance no longer apply, and a read still running with the old key is dropped.
    /// - Parameter account: The account whose key changed.
    func replacedKey(of account: String) async {
        await dropCredit(of: account)
        await refreshCredits()
    }

    /// Forgets the balance and the problem of an account the user removed, and updates the notifications that
    /// named it. A read still running is dropped, so it cannot bring them back.
    /// - Parameter account: The removed account.
    func forget(_ account: String) async {
        await dropCredit(of: account)
        if problems.removeValue(forKey: account) == nil { return }
        if problems.isEmpty {
            notifier.withdraw(.providerProblem)
        } else {
            _ = await notifier.notify(.providerProblem) { problemNotice() }
        }
    }

    /// Forgets an account's balance and its low-credit alert, and drops any read still running.
    private func dropCredit(of account: String) async {
        creditGeneration += 1
        credits[account] = nil
        if lowAccounts.remove(account) == nil { return }
        if lowAccounts.isEmpty {
            notifier.withdraw(.lowCredit)
        } else {
            _ = await notifier.notify(.lowCredit) { lowCreditNotice() }
        }
    }

    /// The notification for the accounts that are low on credit now, or nil when none is.
    private func lowCreditNotice() -> BridgeNotice? {
        let low = lowAccounts.sorted { accountName($0) < accountName($1) }
        if low.count == 1, let account = low.first, let left = credits[account]?.dollarsLeft {
            return .lowCredit(
                account: accountName(account),
                remaining: left.amount,
                cap: left.cap
            )
        }
        return low.isEmpty ? nil : .lowCredits(accounts: low.map(accountName))
    }
}
