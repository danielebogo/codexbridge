import Foundation

/// An API account whose latest turn failed in a way the user can act on.
///
/// The bridge reports it until the account answers again.
struct ProviderProblem: Decodable, Equatable {
    /// What went wrong.
    enum Kind: String, Decodable {
        /// The provider refused the API key.
        case auth

        /// The account has no credit left.
        case credits

        /// The provider did not answer or failed on its side.
        case unavailable

        /// A problem a newer bridge reports and this app does not know yet.
        case other

        /// Decodes a kind, keeping one this app does not know as `other`.
        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: value) ?? .other
        }

        /// The account row's short description.
        var label: String {
            switch self {
            case .auth: return "API key refused"
            case .credits: return "Out of credit"
            case .unavailable: return "Not answering"
            case .other: return "Last request failed"
            }
        }
    }

    /// The account's identifier.
    let connection: String

    /// What went wrong.
    let kind: Kind

    /// When it last happened, in milliseconds since 1970, or nil when an older bridge does not report it.
    let lastAt: Double?

    /// Creates a problem, as tests and previews describe it.
    init(
        connection: String,
        kind: Kind,
        lastAt: Double? = nil
    ) {
        self.connection = connection
        self.kind = kind
        self.lastAt = lastAt
    }
}
