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

        /// A regular expression that every accepted value matches, ignoring case, or nil when the bridge alone checks it.
        var pattern: String?

        /// What to enter instead of a value the pattern refuses.
        var refusal: String?

        /// Why this value cannot be used, or nil when it is empty or may be right.
        func refusal(of value: String) -> String? {
            let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let pattern, !text.isEmpty else { return nil }
            return text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) == nil ? refusal : nil
        }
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

        /// What the key is called, or nil for an API key.
        var label: String?

        /// The name of this way to connect, or nil for an API key.
        var choice: String?

        /// The name of the other way to connect, or nil for a subscription.
        var signInChoice: String?

        /// Which key to use, when not every one works.
        var hint: String?

        /// How a kind of key the tool never accepts begins.
        var refusedPrefix: String?

        /// Why the tool never accepts that kind of key.
        var refusal: String?

        /// Why the tool never accepts this key, or nil when it may.
        func refusal(of key: String) -> String? {
            guard let refusedPrefix, key.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(refusedPrefix) else { return nil }
            return refusal
        }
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

    /// What its tool could still do without Codex asking first, or nil when it acts only through Codex.
    var warning: String?

    /// What to type when the sign-in is a command inside the tool, or nil when it starts by itself.
    var signInHint: String?

    /// Whether the bridge keeps a login of its own for the tool, or nil when it uses the one the tool has.
    var bridgeLogin: Bool?

    /// The addresses to choose from, or nil when there is only one.
    var endpoints: [Endpoint]?

    /// The field for an address the user gives, or nil when the provider has its own.
    var address: Field?

    /// The field for the models the user names, or nil when the provider lists them.
    var modelNames: Field?

    /// The API key its tool also takes, or nil when it only signs in.
    var apiKey: KeyOffer?

    /// The field for another server of the provider, or nil when there is only one.
    var host: Field?

    /// Whether it runs through a signed-in command-line tool.
    var usesCommandLineTool: Bool { method == BridgeConnection.Method.cli.rawValue }

    /// Whether it stands for any API, at an address the user gives.
    var isCustom: Bool { id == Self.customID }

    /// The page where the user gets a key.
    var keyPage: URL? { (keyUrl ?? apiKey?.keyUrl).flatMap(URL.init(string:)) }

    /// What an account needs, in one line.
    var requirement: String {
        if usesCommandLineTool { return "\(apiKey.map { "Subscription or \($0.choice?.lowercased() ?? "API key")" } ?? "Subscription"), through its command-line tool" }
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
    var keyBillingSummary: String {
        apiKey?.billing == billing ? billingSummary(at: "") : "Per token, to your \(company ?? name) API account. Your plan is not used."
    }

    /// How to sign in to its tool, in words.
    var signInExplanation: String {
        [
            signInHint ?? "\(name)’s own sign-in opens in Terminal and your browser.",
            bridgeLogin == true ? "This login is only for Codex Bridge, so sign in here even if you already use \(name) in Terminal." : nil,
            "Your credentials stay with the CLI. Codex Bridge never reads or stores them.",
        ].compactMap { $0 }.joined(separator: " ")
    }

    /// Whether a search finds it, by name, company or identifier.
    func matches(_ search: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty || [name, company ?? "", id].contains { $0.localizedCaseInsensitiveContains(query) }
    }
}
