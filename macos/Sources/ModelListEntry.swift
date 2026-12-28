/// A model in Settings: a configured route, or one a provider offers that Codex does not have yet.
struct ModelListEntry: Identifiable {
    /// Stays the same while the list changes around the entry.
    let id: String

    /// The provider's identity for the model.
    let identity: DiscoveredModel.ID

    /// The provider's name for the model.
    let name: String

    /// The configured route, or nil until the user adds the model.
    let route: BridgeModel?

    /// What the provider's catalog says about the model, or nil when no catalog lists it.
    let offer: ModelCatalog.Entry?

    /// Whether the user has neither added nor dismissed the model since it appeared.
    let isNew: Bool

    /// What the route supports. Before the model is added, only the picture input an API catalog reports is known.
    var capabilities: Set<ModelCapability> {
        var result: Set<ModelCapability> = []
        if route?.reasoning == true { result.insert(.reasoning) }
        if (route.map(\.images) ?? offer?.images) == true { result.insert(.images) }
        return result
    }

    /// The context window, or nil when neither the route nor the catalog reports it.
    var contextSummary: String? { route.map(\.contextSummary) ?? offer?.contextSummary }

    /// The price of the route, or the one the catalog lists before the model is added.
    var pricing: ModelPricing? { route.map(\.pricing) ?? offer?.pricing }

    /// Lists configured routes first, then the models that could be added.
    ///
    /// - Parameter routes: The configured models, including hidden ones.
    /// - Parameter catalogs: Everything the providers reported.
    /// - Parameter new: Models waiting for a decision. They are listed even before a catalog is read again.
    static func entries(
        routes: [BridgeModel],
        catalogs: [ModelCatalog],
        new: [DiscoveredModel]
    ) -> [ModelListEntry] {
        let newIdentities = Set(new.map(\.id))
        let offered = catalogs.flatMap { catalog in zip(catalog.discoveredModels, catalog.models).map { (model: $0, offer: $1) } }
        let offers = Dictionary(offered.map { ($0.model.id, $0.offer) }) { first, _ in first }
        var listed = Set(routes.map(\.identity))
        let configured = routes.map {
            ModelListEntry(
                id: $0.id,
                identity: $0.identity,
                name: $0.originalName ?? $0.name,
                route: $0,
                offer: offers[$0.identity],
                isNew: newIdentities.contains($0.identity)
            )
        }
        let available = (new + offered.map(\.model)).filter { listed.insert($0.id).inserted }.map {
            ModelListEntry(
                // A route ID cannot contain a line break, so the two kinds never collide.
                id: "\($0.id.account)\n\($0.id.model)",
                identity: $0.id,
                name: $0.name,
                route: nil,
                offer: offers[$0.id],
                isNew: newIdentities.contains($0.id)
            )
        }
        return configured + available
    }
}
