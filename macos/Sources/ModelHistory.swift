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

    /// Models the user dismissed, which stay offered even before their catalog is read again. Nil in a record saved
    /// by an earlier version of the app.
    private(set) var dismissed: [DiscoveredModel]?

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
            let account = catalog.account
            if let baseline = known[account] {
                var found: Set<String> = []
                fresh += catalog.discoveredModels.filter {
                    !baseline.contains($0.id.model) && found.insert($0.id.model).inserted
                }
            }
            known[account, default: []].formUnion(current)
            keepOffers(
                of: account,
                named: current
            )
            // A model that still waits takes the price and the limits of the latest catalog.
            let latest = Dictionary(catalog.discoveredModels.map { ($0.id, $0) }) { first, _ in first }
            unseen = unseen.map { latest[$0.id] ?? $0 }
            dismissed = dismissed?.map { latest[$0.id] ?? $0 }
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

    /// Drops everything about an account, so its next catalog is a new baseline.
    mutating func forget(_ account: String) {
        known[account] = nil
        keepOffers(
            of: account,
            named: []
        )
    }

    /// Drops the new and the dismissed models of an account that it no longer offers. They stay known.
    mutating func keepOffers(
        of account: String,
        named names: Set<String>
    ) {
        let isWithdrawn = { (model: DiscoveredModel) in model.id.account == account && !names.contains(model.id.model) }
        unseen.removeAll(where: isWithdrawn)
        dismissed?.removeAll(where: isWithdrawn)
    }

    /// Drops every announced model without adding it.
    mutating func dismissUnseen() {
        dismissed = (dismissed ?? []) + unseen
        unseen = []
    }
}
