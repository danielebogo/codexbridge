/// An account or endpoint the bridge can use, as printed by `app-state.js`.
struct BridgeConnection: Decodable, Equatable, Identifiable {
    /// How the bridge reaches a provider.
    enum Method: String {
        /// A signed-in command-line tool.
        case cli

        /// The provider's own HTTP endpoint.
        case api

        /// The OpenRouter aggregator.
        case openRouter = "openrouter"
    }

    /// The connection's identifier. A provider's default login uses the provider's own name.
    let id: String

    /// The provider it belongs to.
    let provider: String

    /// The name shown to the user.
    let name: String

    /// How the bridge reaches it, as reported. A newer service may report a method this app does not know.
    let method: String

    /// Who pays for it, such as `subscription`.
    let billing: String

    /// Whether its models are offered to Codex, or nil when an older service does not report it.
    var enabled: Bool?

    /// Whether the user left it turned on.
    var isEnabled: Bool { enabled ?? true }

    /// Whether it is the login the provider's own CLI uses by default.
    var isDefaultLogin: Bool { id == provider }

    /// Who pays for it in words, or nil when this app does not know the type.
    var billingName: String? {
        switch billing {
        case "subscription": return "Subscription"
        case "metered": return "Metered"
        case "credits": return "Credit"
        case "free": return "Free"
        default: return nil
        }
    }

    /// The method, or nil when this app does not know it.
    var knownMethod: Method? { Method(rawValue: method) }
}
