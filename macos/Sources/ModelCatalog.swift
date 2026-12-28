import Foundation

/// The models one signed-in provider account reported. Providers that are not ready are left out.
struct ModelCatalog: Decodable, Equatable {
    /// A catalog entry as printed by `app-state.js catalogs`.
    struct Entry: Codable, Equatable {
        /// The provider's model identifier.
        let model: String

        /// The provider's display name for the model.
        let name: String

        /// Tokens the model can take into account, reported only by API routes.
        var contextWindow: Int?

        /// Whether prompts can include pictures, reported only when they can.
        var images: Bool?

        /// What the model costs through this route, or nil when the provider does not list it.
        var pricing: ModelPricing?

        /// The context window in thousands or millions of tokens.
        var contextSummary: String? {
            contextWindow?.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_US")))
        }
    }

    /// The document printed by `app-state.js catalogs`.
    struct Report: Decodable, Equatable {
        /// Catalogs of the accounts that answered.
        let catalogs: [ModelCatalog]

        /// Accounts that did not answer, or nil when an older service does not report them.
        var problems: [AccountProblem]?
    }

    /// The provider that reported the catalog.
    let provider: String

    /// The named account that reported it, or nil for the provider's default login.
    var connection: String?

    /// Every model in the catalog.
    let models: [Entry]

    /// Whether the key could not be proved without a paid request, because the catalog answers anyone or the budget
    /// paused the account.
    var keyUnproved: Bool?

    /// The connection that reported it. A provider's default login uses the provider's own name.
    var account: String { connection ?? provider }

    /// The same models, identified across catalogs.
    var discoveredModels: [DiscoveredModel] {
        models.map {
            DiscoveredModel(
                id: .init(
                    provider: provider,
                    connection: connection,
                    model: $0.model
                ),
                name: $0.name,
                offer: $0
            )
        }
    }
}
