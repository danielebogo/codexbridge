import Foundation

/// The credit left on an account that prepays, such as OpenRouter.
struct ProviderCredit: Decodable, Equatable {
    /// The account's identifier.
    let account: String

    /// Dollars left, or nil when the balance could not be read.
    let remaining: Double?

    /// Why the balance could not be read: `signedOut` for a refused key, `notPermitted` when the key may not read
    /// the balance although its requests work, otherwise `failed`.
    let problem: String?

    /// Creates a balance, or a failed read when `remaining` is nil.
    init(
        account: String,
        remaining: Double? = nil,
        problem: String? = nil
    ) {
        self.account = account
        self.remaining = remaining
        self.problem = problem
    }
}
