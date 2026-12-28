import Foundation

/// What is left on an API account that prepays, such as OpenRouter or DeepSeek.
///
/// An OpenRouter key can also have a spending cap of its own. The cap is not the balance: requests stop when either
/// runs out, so both are kept and shown apart.
struct ProviderCredit: Decodable, Equatable {
    /// The account's identifier.
    let account: String

    /// The ISO code of the balance, such as `USD` or `CNY`, or nil from an older bridge, which reported dollars.
    let currency: String?

    /// The balance left, or nil when it could not be read.
    let remaining: Double?

    /// Why the balance could not be read: `signedOut` for a refused key, `notPermitted` when the key may not read
    /// the balance although its requests work, otherwise `failed`.
    let problem: String?

    /// The key's spending cap in dollars, or nil when the key has none.
    let keyLimit: Double?

    /// Dollars left under the key's spending cap, or nil when the key has none.
    let keyRemaining: Double?

    /// Why the key's cap could not be read, with the same values as `problem`, or nil when it was read or the
    /// provider has no key caps.
    let keyProblem: String?

    /// Creates a balance, or a failed read when `remaining` is nil.
    init(
        account: String,
        currency: String? = nil,
        remaining: Double? = nil,
        problem: String? = nil,
        keyLimit: Double? = nil,
        keyRemaining: Double? = nil,
        keyProblem: String? = nil
    ) {
        self.account = account
        self.currency = currency
        self.remaining = remaining
        self.problem = problem
        self.keyLimit = keyLimit
        self.keyRemaining = keyRemaining
        self.keyProblem = keyProblem
    }

    /// Whether `remaining` comes from an earlier read, because this one could not read the balance.
    var isBalanceFromAnEarlierRead: Bool { problem != nil && remaining != nil }

    /// Whether `keyRemaining` comes from an earlier read, because this one could not read what is left of the cap.
    var isCapFromAnEarlierRead: Bool { keyProblem != nil && keyRemaining != nil }

    /// The same read, with the balance and what is left of the key's cap of an earlier read where this one could
    /// not read them.
    ///
    /// A value that could not be read is not a missing or a recovered one: keeping the last one known stops a
    /// temporary failure from hiding a low balance or cap, or from announcing a recovery that did not happen. The
    /// problems stay, so the kept values can be shown as earlier ones.
    /// - Parameter previous: The last read for the same account, if any.
    func keepingLastKnown(of previous: ProviderCredit?) -> ProviderCredit {
        guard let previous else { return self }
        let keepsBalance = problem != nil && remaining == nil && previous.remaining != nil
        // What was left of another cap says nothing about a new one.
        let keepsCap = keyProblem != nil && keyRemaining == nil && previous.keyRemaining != nil
            && (keyLimit == nil || keyLimit == previous.keyLimit)
        if !keepsBalance && !keepsCap { return self }
        return ProviderCredit(
            account: account,
            currency: keepsBalance ? previous.currency : currency,
            remaining: keepsBalance ? previous.remaining : remaining,
            problem: problem,
            keyLimit: keepsCap ? keyLimit ?? previous.keyLimit : keyLimit,
            keyRemaining: keepsCap ? previous.keyRemaining : keyRemaining,
            keyProblem: keyProblem
        )
    }

    /// Only what the last read found, without the amounts kept from an earlier one.
    var confirmed: ProviderCredit {
        ProviderCredit(
            account: account,
            currency: currency,
            remaining: isBalanceFromAnEarlierRead ? nil : remaining,
            problem: problem,
            keyLimit: isCapFromAnEarlierRead ? nil : keyLimit,
            keyRemaining: isCapFromAnEarlierRead ? nil : keyRemaining,
            keyProblem: keyProblem
        )
    }

    /// The ISO code of the balance, dollars unless the provider bills in another currency.
    var currencyCode: String { currency ?? "USD" }

    /// The dollars left before requests stop: the lower of the balance and the key's cap, with the cap when it is
    /// the lower one. Nil when neither was read, or when the balance is in another currency and the key has no cap.
    ///
    /// `isUpperBound` is true while what is left of the key's cap could not be read: the key may have less than the
    /// amount, whether that is the cap itself or the balance.
    var dollarsLeft: (amount: Double, cap: Double?, isUpperBound: Bool)? {
        let balance = currencyCode == "USD" ? remaining : nil
        // A cap whose amount left could not be read still bounds what the key can spend.
        let capLeft = keyRemaining ?? (keyProblem != nil ? keyLimit : nil)
        let isUpperBound = keyProblem != nil && keyRemaining == nil
        if let capLeft, let keyLimit, capLeft <= balance ?? .infinity {
            return (capLeft, keyLimit, isUpperBound)
        }
        return balance.map { ($0, nil, isUpperBound) }
    }

    /// An amount in the balance's currency, such as `$3.20` or `¥42.50`.
    func formatted(_ amount: Double) -> String {
        amount.formatted(.currency(code: currencyCode).locale(Locale(identifier: "en_US")))
    }
}
