/// Whether an account can be used, as last seen by a check of its CLI.
enum AccountState: String, Decodable {
    /// The CLI listed the account's models.
    case signedIn

    /// The CLI says that nobody is signed in, or that the sign-in expired.
    case signedOut

    /// The CLI is not on this Mac.
    case notInstalled

    /// The check failed for another reason, such as no connection. It says nothing about the sign-in.
    case failed

    /// Reads the reasons this app knows. A newer service's reason counts as a failed check.
    init(from decoder: Decoder) throws {
        self = AccountState(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
    }
}
