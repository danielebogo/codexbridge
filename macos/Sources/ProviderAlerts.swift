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

    /// Accounts whose balance fell below the threshold and is not known to have recovered.
    private var lowAccounts: Set<String> = []

    /// The accounts the low-credit notification on screen names: as low, and as ones that could not be checked.
    private var namedAccounts: (low: Set<String>, unverified: Set<String>) = ([], [])

    /// The problems the notification on screen describes.
    private var describedProblems: [String: ProviderProblem.Kind] = [:]

    /// Updates each notification one state at a time, so that none is submitted twice while macOS answers.
    private let lowCreditUpdate = SerialUpdate()

    /// Does the same for the notification about problems.
    private let problemUpdate = SerialUpdate()

    /// When each account's key was last replaced or proved, in seconds since 1970. A refusal before that is settled,
    /// also after the app restarts, because the bridge reports it until the next answered turn.
    private var keyDates: [String: Double] {
        didSet { defaults.set(keyDates, forKey: Self.keyDatesKey) }
    }

    /// Reads balances again while the app runs.
    private var timer: Timer?

    /// Counts, by account, the replaced keys and the removals, so that a read that started before one drops that
    /// account's result and keeps the others.
    private var creditGenerations: [String: Int] = [:]

    /// Numbers the reads in the order they start.
    private var readCount = 0

    /// The number of the latest read whose report was applied. A report lists every account with a balance, so an
    /// older read that ends later says nothing newer about any account and is dropped.
    private var appliedRead = 0

    /// The accounts the last status that read the configuration listed, or nil before one. A balance of another
    /// account is neither kept nor announced, even from a read that started earlier.
    private var listedAccounts: Set<String>?

    /// Stores when the keys were replaced or proved.
    private static let keyDatesKey = "apiKeyDates"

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
        keyDates = defaults.object(forKey: Self.keyDatesKey) as? [String: Double] ?? [:]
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
    /// that recovered. A notification macOS did not accept is tried again at the next status.
    func observe(_ reported: [ProviderProblem]) async {
        let current = Dictionary(reported.filter { !isSettled($0) }.map { ($0.connection, $0.kind) }) { first, _ in first }
        if current != problems { problems = current }
        await problemUpdate.run { await updateProblemNotice() }
    }

    /// Replaces the notification about problems when it no longer describes them, or withdraws it when none is left.
    private func updateProblemNotice() async {
        if problems == describedProblems { return }
        if problems.isEmpty {
            describedProblems = [:]
            notifier.withdraw(.providerProblem)
            return
        }
        // Described when macOS is ready, so the notification names the accounts affected by then.
        var submitted: [String: ProviderProblem.Kind] = [:]
        let accepted = await notifier.notify(.providerProblem) {
            if problems == describedProblems { return nil }
            submitted = problems
            return problemNotice()
        }
        if accepted { describedProblems = submitted }
    }

    /// Whether a refusal concerns a key the account no longer uses, or one a later check proved.
    private func isSettled(_ problem: ProviderProblem) -> Bool {
        guard problem.kind == .auth, let lastAt = problem.lastAt, let date = keyDates[problem.connection] else { return false }
        return lastAt <= date * 1000
    }

    /// Ends the refusal of an account whose key was proved. Its other problems need an answered turn.
    /// - Parameter account: The account whose key works.
    /// - Parameter date: When the key was proved.
    func keyVerified(
        of account: String,
        at date: Date = Date()
    ) async {
        await announce((low: false, problems: settleRefusal(of: account, at: date)))
    }

    /// Forgets a refusal from before a key was replaced or proved.
    /// - Returns: Whether one was shown.
    private func settleRefusal(
        of account: String,
        at date: Date
    ) -> Bool {
        keyDates[account] = date.timeIntervalSince1970
        guard problems[account] == .auth else { return false }
        problems[account] = nil
        return true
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
    /// not be read keeps the last one known. A cap whose amount left could not be read can show a low balance but
    /// never a recovery. An account's result that a key replacement or a removal overtook is dropped, and so is one
    /// of an account the latest status does not list.
    func refreshCredits() async {
        let started = creditGenerations
        readCount += 1
        let number = readCount
        guard let fetched = await readCredits(), number > appliedRead else { return }
        appliedRead = number
        // Overtaken by a key replacement or a removal while this read ran.
        let isOvertaken = { (account: String) in self.creditGenerations[account] != started[account] }
        let isListed = { (account: String) in self.listedAccounts?.contains(account) ?? true }
        let read = fetched
            .filter { !isOvertaken($0.account) && isListed($0.account) }
            .map { $0.keepingLastKnown(of: credits[$0.account]) }
        // An account a newer change overtook keeps what that change found.
        let overtaken = credits.filter { isOvertaken($0.key) && isListed($0.key) }
        credits = overtaken.merging(read.map { ($0.account, $0) }) { _, new in new }
        for credit in read {
            // Only dollars are compared with the threshold, which is set in dollars.
            guard let left = credit.dollarsLeft else { continue }
            if left.amount < lowCreditThreshold {
                lowAccounts.insert(credit.account)
            } else if !left.isUpperBound {
                lowAccounts.remove(credit.account)
            }
        }
        lowAccounts.formIntersection(credits.keys)
        await lowCreditUpdate.run { await updateLowCreditNotice() }
    }

    /// Forgets the balance and the alert of an account whose key was replaced, then reads the balances again.
    ///
    /// The old key's refusal, cap and balance no longer apply, and a read still running with the old key is dropped.
    /// - Parameter account: The account whose key changed.
    func replacedKey(of account: String) async {
        var changed = drop([account], withProblems: false)
        changed.problems = settleRefusal(of: account, at: Date())
        await announce(changed)
        await refreshCredits()
    }

    /// Forgets the balance and the problem of an account the user removed, and updates the notifications that
    /// named it. A read still running is dropped, so it cannot bring them back.
    /// - Parameter account: The removed account.
    func forget(_ account: String) async {
        await announce(drop([account], withProblems: true))
    }

    /// Applies the accounts of a status: forgets the removed ones, and keeps balances and alerts only for the listed
    /// ones, including results of reads still running, so that an account removed before the app read any status
    /// is never shown or announced.
    ///
    /// Every change is made before the notifications are updated, so a newer status applied meanwhile is never
    /// overwritten by this one.
    /// - Parameters:
    ///   - accounts: The accounts the status lists, or nil when it could not read the configuration.
    ///   - forgotten: Accounts to forget whether or not the status lists them.
    func reconcile(
        listed accounts: Set<String>?,
        forgetting forgotten: Set<String>
    ) async {
        var dropped = forgotten
        if let accounts {
            listedAccounts = accounts
            dropped.formUnion(Set(credits.keys).union(lowAccounts).union(problems.keys).subtracting(accounts))
        }
        await announce(drop(dropped, withProblems: true))
    }

    /// Forgets accounts' balances and low-credit alerts, and their problems when asked, and drops their results
    /// from any read still running. Nothing waits here, so the changes are made together.
    /// - Returns: Which of the notifications need to follow.
    private func drop(
        _ accounts: Set<String>,
        withProblems: Bool
    ) -> (low: Bool, problems: Bool) {
        var changed = (low: false, problems: false)
        for account in accounts {
            creditGenerations[account, default: 0] += 1
            credits[account] = nil
            if lowAccounts.remove(account) != nil { changed.low = true }
            if withProblems { keyDates[account] = nil }
            if withProblems, problems.removeValue(forKey: account) != nil { changed.problems = true }
        }
        return changed
    }

    /// Updates or withdraws the notifications a change affected. Each one describes the state when macOS shows it.
    private func announce(_ changed: (low: Bool, problems: Bool)) async {
        if changed.low { await lowCreditUpdate.run { await updateLowCreditNotice() } }
        if changed.problems { await problemUpdate.run { await updateProblemNotice() } }
    }

    /// Announces the accounts known to be low that no notification named yet, and stops naming the recovered ones.
    ///
    /// Each low account is announced once. One that can no longer be checked keeps its notification, and one that
    /// could not be checked is announced once it is known to be low. A notification macOS did not accept is tried
    /// again at the next read.
    private func updateLowCreditNotice() async {
        if lowAccounts.isEmpty {
            if namedAccounts.low.isEmpty && namedAccounts.unverified.isEmpty { return }
            namedAccounts = ([], [])
            notifier.withdraw(.lowCredit)
            return
        }
        if !isLowCreditNoticeDue { return }
        var submitted = namedAccounts
        // Decided and described when macOS is ready, so the notification names the accounts that are low by then.
        let accepted = await notifier.notify(.lowCredit) {
            if !isLowCreditNoticeDue { return nil }
            let low = knownLowAccounts
            submitted = (low, low.isEmpty ? unverifiedAccounts : [])
            return lowCreditNotice()
        }
        if accepted { namedAccounts = submitted }
    }

    /// Whether a low account was never named as low, or the notification on screen names one that recovered.
    private var isLowCreditNoticeDue: Bool {
        let named = namedAccounts.low.union(namedAccounts.unverified)
        return !knownLowAccounts.isSubset(of: namedAccounts.low) || !named.isSubset(of: lowAccounts)
    }

    /// Accounts whose last read shows less than the threshold. An amount kept from an earlier read proves nothing.
    private var knownLowAccounts: Set<String> {
        lowAccounts.filter { account in
            credits[account]?.confirmed.dollarsLeft.map { $0.amount < lowCreditThreshold } ?? false
        }
    }

    /// Accounts that were low, and may have recovered because what is left could not be read.
    private var unverifiedAccounts: Set<String> {
        lowAccounts.subtracting(knownLowAccounts).filter { account in
            credits[account].map { $0.problem != nil || $0.keyProblem != nil } ?? true
        }
    }

    /// The notification for the accounts that are low on credit now, or nil when none is.
    ///
    /// An account that could not be checked is named only when no other is known to be low, and never as one that
    /// needs a top-up.
    private func lowCreditNotice() -> BridgeNotice? {
        let low = knownLowAccounts.sorted { accountName($0) < accountName($1) }
        if low.isEmpty {
            let unverified = unverifiedAccounts.map(accountName).sorted()
            return unverified.isEmpty ? nil : .creditUnverified(accounts: unverified)
        }
        if low.count == 1, let account = low.first, let left = credits[account]?.confirmed.dollarsLeft {
            if left.isUpperBound, let cap = left.cap {
                return .lowCreditCap(
                    account: accountName(account),
                    cap: cap
                )
            }
            return .lowCredit(
                account: accountName(account),
                remaining: left.amount,
                cap: left.cap
            )
        }
        return .lowCredits(accounts: low.map(accountName))
    }
}
