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

    /// What the catalog said about the model, or nil for one saved by an earlier version of the app.
    var offer: ModelCatalog.Entry?
}

/// Filters shared by every place that counts the new models.
extension Array where Element == DiscoveredModel {
    /// The models that still wait for a decision: not in the picker yet, and from accounts that are turned on.
    ///
    /// The menu bar dot, the popover and the notifications all count with this, so they always agree.
    /// - Parameters:
    ///   - added: Models in the Codex picker.
    ///   - disabledAccounts: Accounts the user turned off.
    func waiting(
        added: Set<DiscoveredModel.ID>,
        disabledAccounts: Set<String>
    ) -> [DiscoveredModel] {
        filter { !added.contains($0.id) && !disabledAccounts.contains($0.id.account) }
    }
}
