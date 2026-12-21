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

    /// The method, or nil when this app does not know it.
    var knownMethod: Method? { Method(rawValue: method) }
}
