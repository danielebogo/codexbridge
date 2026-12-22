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
    private let readCredits: () async -> [ProviderCredit]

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

    /// Stores the threshold.
    private static let thresholdKey = "lowCreditThreshold"

    /// Restores the saved threshold without reading anything yet.
    init(
        readCredits: @escaping () async -> [ProviderCredit],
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
    func observe(_ reported: [ProviderProblem]) async {
        let previous = problems
        problems = Dictionary(reported.map { ($0.connection, $0.kind) }) { first, _ in first }
        if problems.isEmpty {
            if !previous.isEmpty { notifier.withdraw(.providerProblem) }
            return
        }
        if !reported.contains(where: { previous[$0.connection] != $0.kind }) { return }
        let affected = reported.map(\.connection).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        let notice: BridgeNotice
        if affected.count == 1, let problem = reported.first {
            notice = .providerProblem(
                account: accountName(problem.connection),
                kind: problem.kind
            )
        } else {
            notice = .providerProblems(accounts: affected.map(accountName))
        }
        _ = await notifier.notify(.providerProblem) { notice }
    }

    /// Reads the balances and announces the ones that fell below the threshold.
    ///
    /// An OpenRouter key counts with what is left under its spending cap when that is lower. A balance that could
    /// not be read, or one in another currency, is shown as such and announced neither way.
    func refreshCredits() async {
        let read = await readCredits()
        credits = Dictionary(read.map { ($0.account, $0) }) { first, _ in first }
        let hadLowAccounts = !lowAccounts.isEmpty
        var newlyLow = false
        for credit in read {
            // Only dollars are compared with the threshold, which is set in dollars.
            guard let left = credit.dollarsLeft else { continue }
            if left.amount >= lowCreditThreshold {
                lowAccounts.remove(credit.account)
            } else if lowAccounts.insert(credit.account).inserted {
                newlyLow = true
            }
        }
        lowAccounts.formIntersection(read.map(\.account))
        if hadLowAccounts, lowAccounts.isEmpty { notifier.withdraw(.lowCredit) }
        if !newlyLow { return }
        let low = read.filter { lowAccounts.contains($0.account) }
        let notice: BridgeNotice
        if low.count == 1, let credit = low.first, let left = credit.dollarsLeft {
            notice = .lowCredit(
                account: accountName(credit.account),
                remaining: left.amount,
                cap: left.cap
            )
        } else {
            notice = .lowCredits(accounts: low.map { accountName($0.account) })
        }
        _ = await notifier.notify(.lowCredit) { notice }
    }
}
