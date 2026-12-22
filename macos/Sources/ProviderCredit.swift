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

    /// Creates a balance, or a failed read when `remaining` is nil.
    init(
        account: String,
        currency: String? = nil,
        remaining: Double? = nil,
        problem: String? = nil,
        keyLimit: Double? = nil,
        keyRemaining: Double? = nil
    ) {
        self.account = account
        self.currency = currency
        self.remaining = remaining
        self.problem = problem
        self.keyLimit = keyLimit
        self.keyRemaining = keyRemaining
    }

    /// The ISO code of the balance, dollars unless the provider bills in another currency.
    var currencyCode: String { currency ?? "USD" }

    /// The dollars left before requests stop: the lower of the balance and the key's cap, with the cap when it is
    /// the lower one. Nil when neither was read, or when the balance is in another currency and the key has no cap.
    var dollarsLeft: (amount: Double, cap: Double?)? {
        let balance = currencyCode == "USD" ? remaining : nil
        if let keyRemaining, let keyLimit, keyRemaining <= balance ?? .infinity {
            return (keyRemaining, keyLimit)
        }
        return balance.map { ($0, nil) }
    }

    /// An amount in the balance's currency, such as `$3.20` or `¥42.50`.
    func formatted(_ amount: Double) -> String {
        amount.formatted(.currency(code: currencyCode).locale(Locale(identifier: "en_US")))
    }
}
