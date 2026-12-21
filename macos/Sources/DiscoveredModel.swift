/// A model offered by a provider CLI, identified independently of its display name.
struct DiscoveredModel: Codable, Equatable {
    /// The provider's stable identity for a model.
    struct ID: Codable, Hashable {
        /// The CLI that offers the model, such as `claude` or `grok`.
        let provider: String

        /// The named account that offers it, or nil for the provider's default login.
        var connection: String?

        /// The provider's own model identifier.
        let model: String

        /// The connection that offers it. A provider's default login uses the provider's own name.
        var account: String { connection ?? provider }
    }

    /// The identity used to decide whether the model is new.
    let id: ID

    /// The name shown to the user.
    let name: String
}
