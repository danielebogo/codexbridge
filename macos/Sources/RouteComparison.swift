/// The configured routes to one model, so the user can choose which accounts offer it.
struct RouteComparison: Identifiable {
    /// The provider's identifier for the model, shared by every route.
    let id: String

    /// The provider's name for the model.
    let name: String

    /// Every configured route, including hidden ones.
    let routes: [BridgeModel]

    /// Identifiers with multiple configured routes, including hidden ones.
    static func comparableModels(in models: [BridgeModel]) -> Set<String> {
        var seen: Set<String> = []
        var comparable: Set<String> = []
        for route in models where !seen.insert(route.model).inserted {
            comparable.insert(route.model)
        }
        return comparable
    }

    /// Compares the routes to a model.
    ///
    /// - Returns: Nil unless there are at least two.
    init?(
        model: String,
        in models: [BridgeModel]
    ) {
        let routes = models.filter { $0.model == model }
        guard routes.count > 1 else { return nil }
        id = model
        name = routes[0].originalName ?? routes[0].name
        self.routes = routes
    }

    /// Says how many routes there are and how many Codex shows.
    ///
    /// - Parameter isVisible: Whether the picker shows a route.
    func summary(isVisible: (BridgeModel) -> Bool) -> String {
        let shown = routes.filter(isVisible).count
        let state: String
        switch shown {
        case 0: state = "none enabled"
        case routes.count: state = shown == 2 ? "both enabled" : "all enabled"
        default: state = "\(shown) enabled"
        }
        return "Available on \(routes.count) routes · \(state). Codex lists each route under its own name, so you always know which account a turn uses."
    }
}
