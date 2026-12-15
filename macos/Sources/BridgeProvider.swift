/// A provider and the models configured for it.
struct BridgeProvider: Identifiable {
    /// Display names shared by model controls and the list of supported folder grant providers.
    static let names = [
        "claude": "Claude Code",
        "grok": "Grok",
        "antigravity": "Google Antigravity"
    ]

    /// The provider's identifier in the bridge configuration.
    let id: String

    /// The name shown to the user.
    let name: String

    /// The provider's models, in the order the bridge lists them.
    let models: [BridgeModel]

    /// Groups models by provider, keeping the order in which providers and models appear.
    static func grouping(_ models: [BridgeModel]) -> [BridgeProvider] {
        var ids: [String] = []
        for model in models where !ids.contains(model.provider) { ids.append(model.provider) }
        return ids.map { id in
            let models = models.filter { $0.provider == id }
            return BridgeProvider(
                id: id,
                name: models[0].providerName,
                models: models
            )
        }
    }
}
