/// An account that did not list its models, as printed by `app-state.js catalogs`.
struct AccountProblem: Decodable, Equatable {
    /// The provider it belongs to.
    let provider: String

    /// The named account, or nil for the provider's default login.
    var connection: String?

    /// Why it did not answer.
    let reason: AccountState

    /// The connection's identifier. A provider's default login uses the provider's own name.
    var account: String { connection ?? provider }
}
