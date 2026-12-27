/// An account or endpoint the bridge can use, as printed by `app-state.js`.
struct BridgeConnection: Decodable, Equatable, Identifiable {
    /// The value of `auth` for a command-line tool that uses an API key.
    private static let apiKeyAuth = "apiKey"

    /// How an account identifies itself to its provider.
    enum Method: String {
        /// A signed-in command-line tool.
        case cli

        /// An API key, over HTTP or through a command-line tool.
        case api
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

    /// Whether an API connection's key is saved, or nil for a command-line tool and for older services.
    var hasKey: Bool?

    /// Whether the monthly budget paused it, or nil when an older service does not report it.
    var paused: Bool?

    /// The provider's name, or nil when an older service does not report it.
    var providerName: String?

    /// Who receives its prompts, or nil when only the user knows whose server it is.
    var company: String?

    /// The models the user named, where the provider does not list them.
    var modelNames: [String]?

    /// How a command-line tool identifies itself when it does not sign in, or nil when it does and for older services.
    var auth: String?

    /// Whether the user left it turned on.
    var isEnabled: Bool { enabled ?? true }

    /// Whether the monthly budget paused it. A paused account is also turned off, and its chats stop too.
    var isPaused: Bool { paused ?? false }

    /// Whether it is the login the provider's own CLI uses by default.
    var isDefaultLogin: Bool { id == provider }

    /// Who pays for it in words, or nil when this app does not know the type.
    var billingName: String? { Self.name(ofBilling: billing) }

    /// A billing type in words, such as `Subscription`, or nil when this app does not know it.
    static func name(ofBilling billing: String) -> String? {
        switch billing {
        case "subscription": return "Subscription"
        case "metered": return "Metered"
        case "credits": return "Credit"
        case "free": return "Free"
        default: return nil
        }
    }

    /// The method, or nil when this app does not know it.
    var knownMethod: Method? { auth == Self.apiKeyAuth ? .api : Method(rawValue: method) }

    /// Whether it reaches its provider with an API key rather than a signed-in tool.
    var usesApiKey: Bool { knownMethod == .api }

    /// How the bridge reaches it, in words. A method this app does not know keeps its identifier.
    var methodName: String {
        switch knownMethod {
        case .cli: return "Command-line tool"
        case .api where method == Method.cli.rawValue: return "API key, through \(BridgeProvider.names[provider] ?? provider)"
        case .api: return "API key"
        case nil: return method
        }
    }
}
