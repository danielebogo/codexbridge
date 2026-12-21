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

    /// Whether the user has neither added nor dismissed the model since it appeared.
    let isNew: Bool

    /// What the route supports. Empty until the model is added, because catalogs do not say.
    var capabilities: Set<ModelCapability> {
        var result: Set<ModelCapability> = []
        if route?.reasoning == true { result.insert(.reasoning) }
        if route?.images == true { result.insert(.images) }
        return result
    }

    /// Lists configured routes first, then the models that could be added.
    ///
    /// - Parameter routes: The configured models, including hidden ones.
    /// - Parameter offered: Everything the providers reported.
    /// - Parameter new: Models waiting for a decision. They are listed even before a catalog is read again.
    static func entries(
        routes: [BridgeModel],
        offered: [DiscoveredModel],
        new: [DiscoveredModel]
    ) -> [ModelListEntry] {
        let newIdentities = Set(new.map(\.id))
        var listed = Set(routes.map(\.identity))
        let configured = routes.map {
            ModelListEntry(
                id: $0.id,
                identity: $0.identity,
                name: $0.originalName ?? $0.name,
                route: $0,
                isNew: newIdentities.contains($0.identity)
            )
        }
        let available = (new + offered).filter { listed.insert($0.id).inserted }.map {
            ModelListEntry(
                // A route ID cannot contain a line break, so the two kinds never collide.
                id: "\($0.id.account)\n\($0.id.model)",
                identity: $0.id,
                name: $0.name,
                route: nil,
                isNew: newIdentities.contains($0.id)
            )
        }
        return configured + available
    }
}
