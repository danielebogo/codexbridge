import Foundation

/// A provider the bridge can add an account for, and what its form asks, as printed by `app-state.js providers`.
struct ProviderListing: Decodable, Equatable, Identifiable {
    /// The document printed by `app-state.js providers`.
    struct Report: Decodable {
        /// Every provider, in the bridge's own order.
        let providers: [ProviderListing]
    }

    /// A field whose name and explanation depend on the provider.
    struct Field: Decodable, Equatable {
        /// What the field is called, such as `Endpoint`.
        let label: String

        /// A value that shows the expected format.
        let example: String

        /// Where to find the value.
        let hint: String
    }

    /// One of the provider's own addresses.
    struct Endpoint: Decodable, Equatable {
        /// The region or plan it belongs to.
        let name: String

        /// The address.
        let baseUrl: String

        /// Who pays for it, when it differs from the provider's other addresses.
        var billing: String?
    }

    /// The API key a command-line tool takes instead of a sign-in.
    struct KeyOffer: Decodable, Equatable {
        /// The name to suggest for an account that uses it.
        let accountName: String

        /// Who pays for it, such as `metered`.
        let billing: String

        /// Where the user gets a key.
        let keyUrl: String
    }

    /// The identifier of the provider reached at an address the user gives.
    static let customID = "custom"

    /// The provider's identifier in the bridge configuration.
    let id: String

    /// The provider's name.
    let name: String

    /// How the bridge reaches it.
    let method: String

    /// Who pays for it, such as `subscription`.
    let billing: String

    /// Who receives the prompts and bills for them, or nil when only the user knows.
    var company: String?

    /// Where the user gets a key.
    var keyUrl: String?

    /// What to know before sending prompts.
    var note: String?

    /// The addresses to choose from, or nil when there is only one.
    var endpoints: [Endpoint]?

    /// The field for an address the user gives, or nil when the provider has its own.
    var address: Field?

    /// The field for the models the user names, or nil when the provider lists them.
    var modelNames: Field?

    /// The API key its tool also takes, or nil when it only signs in.
    var apiKey: KeyOffer?

    /// Whether it runs through a signed-in command-line tool.
    var usesCommandLineTool: Bool { method == BridgeConnection.Method.cli.rawValue }

    /// Whether it stands for any API, at an address the user gives.
    var isCustom: Bool { id == Self.customID }

    /// The page where the user gets a key.
    var keyPage: URL? { (keyUrl ?? apiKey?.keyUrl).flatMap(URL.init(string:)) }

    /// What an account needs, in one line.
    var requirement: String {
        if usesCommandLineTool { return "\(apiKey == nil ? "Subscription" : "Subscription or API key"), through its command-line tool" }
        // "Base URL" reads better as the address it is.
        let extra = [address?.label, modelNames?.label].compactMap { $0 == "Base URL" ? "address" : $0?.lowercased() }
        return (["API key"] + extra).formatted(.list(type: .and).locale(Locale(identifier: "en_US")))
    }

    /// Who pays for what an account uses, in words.
    ///
    /// - Parameter address: The address chosen among `endpoints`, because a plan can have its own.
    func billingSummary(at address: String) -> String {
        guard let company else { return "By whoever runs the server" }
        switch endpoints?.first(where: { $0.baseUrl == address })?.billing ?? billing {
        case "subscription": return "Included in your \(name) plan, within its limits"
        case "credits": return "From your \(company) credit"
        case "free": return "Free, within \(company)’s limits"
        default: return "Per token, by \(company)"
        }
    }

    /// Who pays for an account that uses an API key through the provider's tool, in words.
    var keyBillingSummary: String { "Per token, to your \(company ?? name) API account. Your plan is not used." }

    /// Whether a search finds it, by name, company or identifier.
    func matches(_ search: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty || [name, company ?? "", id].contains { $0.localizedCaseInsensitiveContains(query) }
    }
}
