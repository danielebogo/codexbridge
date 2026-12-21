/// Remembers which provider models the user already knows about.
///
/// This is the app's own record. It never changes the bridge's model configuration.
struct ModelHistory: Codable, Equatable {
    /// Every model identifier ever reported, by account. An account's first catalog is its baseline.
    ///
    /// A provider's default login is stored under the provider's own name.
    private(set) var known: [String: Set<String>] = [:]

    /// New models the user has neither added nor dismissed.
    private(set) var unseen: [DiscoveredModel] = []

    /// Adds the latest catalogs and returns the models that appeared since the previous ones.
    ///
    /// Known models are never forgotten, so a provider outage or a model that comes back is not news.
    /// - Parameter catalogs: The providers that answered this time.
    /// - Parameter added: Models already in the bridge's picker.
    mutating func record(
        _ catalogs: [ModelCatalog],
        added: Set<DiscoveredModel.ID>
    ) -> [DiscoveredModel] {
        var fresh: [DiscoveredModel] = []
        for catalog in catalogs where !catalog.models.isEmpty {
            let current = Set(catalog.models.map(\.model))
            let account = catalog.connection ?? catalog.provider
            if let baseline = known[account] {
                var found: Set<String> = []
                for entry in catalog.models where !baseline.contains(entry.model) && found.insert(entry.model).inserted {
                    fresh.append(DiscoveredModel(
                        id: .init(
                            provider: catalog.provider,
                            connection: catalog.connection,
                            model: entry.model
                        ),
                        name: entry.name
                    ))
                }
            }
            known[account, default: []].formUnion(current)
            unseen.removeAll { ($0.id.connection ?? $0.id.provider) == account && !current.contains($0.id.model) }
        }
        fresh.removeAll { added.contains($0.id) }
        unseen += fresh
        removeUnseen(added)
        return fresh
    }

    /// Drops models the user has added to the picker.
    mutating func removeUnseen(_ added: Set<DiscoveredModel.ID>) {
        unseen.removeAll { added.contains($0.id) }
    }

    /// Drops every announced model without adding it.
    mutating func dismissUnseen() {
        unseen = []
    }
}
