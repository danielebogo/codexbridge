/// The models one signed-in provider CLI reported. Providers that are not ready are left out.
struct ModelCatalog: Decodable, Equatable {
    /// A catalog entry as printed by `app-state.js catalogs`.
    struct Entry: Decodable, Equatable {
        /// The provider's model identifier.
        let model: String

        /// The provider's display name for the model.
        let name: String
    }

    /// The document printed by `app-state.js catalogs`.
    struct Report: Decodable {
        /// Catalogs of the providers that answered.
        let catalogs: [ModelCatalog]
    }

    /// The provider that reported the catalog.
    let provider: String

    /// Every model in the catalog.
    let models: [Entry]
}
