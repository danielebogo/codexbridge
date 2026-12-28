import Testing

// Failure modes:
// - A model listed twice because it is both configured and offered, or both new and offered
// - The same model on two accounts merged into one entry
// - A dismissed model that can no longer be found
// - A filter that hides matches in the alias or the account name
// - A comparison of a single route, or one that leaves out a hidden route
// - An API model that reads images, hidden by the Images filter until it is added
struct ModelListTests {
    /// Builds a configured model.
    private func route(
        _ id: String,
        connection: String? = nil,
        model: String,
        alias: String? = nil,
        visible: Bool = true
    ) -> BridgeModel {
        BridgeModel(
            id: id,
            name: alias ?? model.uppercased(),
            provider: "claude",
            connection: connection,
            model: model,
            visible: visible,
            originalName: model.uppercased(),
            reasoning: model == "opus",
            images: true
        )
    }

    /// Builds a model a provider offers.
    private func offer(
        _ model: String,
        connection: String? = nil
    ) -> DiscoveredModel {
        DiscoveredModel(
            id: .init(
                provider: "claude",
                connection: connection,
                model: model
            ),
            name: model.uppercased()
        )
    }

    /// Builds what an account offers.
    private func catalog(
        _ models: [String],
        connection: String? = nil
    ) -> ModelCatalog {
        ModelCatalog(
            provider: "claude",
            connection: connection,
            models: models.map { .init(model: $0, name: $0.uppercased()) }
        )
    }

    /// Two accounts with the same model, a hidden route, a new model and a dismissed one.
    private var entries: [ModelListEntry] {
        ModelListEntry.entries(
            routes: [
                route("opus", model: "opus", alias: "Daily driver"),
                route("work--opus", connection: "work", model: "opus"),
                route("haiku", model: "haiku", visible: false),
            ],
            catalogs: [
                catalog(["opus", "haiku", "fable", "sonnet"]),
                catalog(["fable"], connection: "work"),
            ],
            new: [offer("fable"), offer("haiku")]
        )
    }

    @Test func test_comparableModels_hiddenSecondRoute_includesOnlySharedModels() {
        let routes = [
            route("opus", model: "opus"),
            route("work--opus", connection: "work", model: "opus", visible: false),
            route("haiku", model: "haiku"),
        ]

        let comparable = RouteComparison.comparableModels(in: routes)

        #expect(comparable == ["opus"])
    }

    @Test func test_comparison_severalRoutes_includesHiddenOnes() throws {
        let routes = [
            route("opus", model: "opus", alias: "Daily driver"),
            route("work--opus", connection: "work", model: "opus", visible: false),
            route("haiku", model: "haiku"),
        ]

        let comparison = try #require(RouteComparison(model: "opus", in: routes))

        #expect(comparison.name == "OPUS")
        #expect(comparison.routes.map(\.id) == ["opus", "work--opus"])
        #expect(comparison.summary(isVisible: \.visible).hasPrefix("Available on 2 routes · 1 enabled."))
        #expect(comparison.summary { _ in true }.contains("both enabled"))
        #expect(comparison.summary { _ in false }.contains("none enabled"))
        #expect(RouteComparison(model: "haiku", in: routes) == nil)
    }

    /// Filters the entries as Settings does.
    private func apply(_ filter: ModelFilter) -> [String] {
        filter.apply(
            to: entries,
            isEnabled: { $0.route?.visible == true },
            accountName: { $0.identity.account == "work" ? "Work account" : "Claude Code" }
        ).map { "\($0.identity.account)/\($0.identity.model)" }
    }

    @Test func test_entries_everySource_listsEachRouteAndOfferOnce() {
        #expect(apply(ModelFilter(scope: .all)) == [
            "claude/opus", "work/opus", "claude/haiku", "claude/fable", "claude/sonnet", "work/fable",
        ])
        #expect(Set(entries.map(\.id)).count == entries.count)
        #expect(entries.first?.name == "OPUS")
    }

    @Test func test_filter_scope_separatesEnabledNewAndDismissed() {
        #expect(apply(ModelFilter()) == ["claude/opus", "work/opus"])
        #expect(apply(ModelFilter(scope: .new)) == ["claude/haiku", "claude/fable"])
    }

    @Test func test_filter_accountAndCapability_combine() {
        #expect(apply(ModelFilter(scope: .all, account: "work")) == ["work/opus", "work/fable"])
        #expect(apply(ModelFilter(scope: .all, account: "work", capability: .reasoning)) == ["work/opus"])
    }

    @Test func test_filter_search_coversAliasIdentifierAndAccount() {
        #expect(apply(ModelFilter(scope: .all, search: "daily")) == ["claude/opus"])
        #expect(apply(ModelFilter(scope: .all, search: "work fab")) == ["work/fable"])
        #expect(apply(ModelFilter(scope: .all, search: "  ")).count == entries.count)
        #expect(apply(ModelFilter(scope: .all, search: "gpt")).isEmpty)
    }

    @Test func test_entries_apiModelNotAdded_keepsWhatItsCatalogReports() throws {
        let pricing = ModelPricing(input: 0.4, output: 1.6)
        let catalog = ModelCatalog(
            provider: "openrouter",
            connection: "openrouter-work",
            models: [
                .init(model: "vision", name: "Vision", contextWindow: 256_000, images: true, pricing: pricing),
                .init(model: "text", name: "Text"),
            ]
        )

        let entries = ModelListEntry.entries(
            routes: [],
            catalogs: [catalog],
            new: catalog.discoveredModels
        )
        let withImages = ModelFilter(scope: .all, capability: .images).apply(
            to: entries,
            isEnabled: { _ in false },
            accountName: { $0.identity.account }
        )

        let vision = try #require(withImages.first)
        #expect(withImages.count == 1)
        #expect(vision.identity.model == "vision")
        #expect(vision.contextSummary == "256K")
        #expect(vision.pricing == pricing)
        #expect(entries.last?.capabilities.isEmpty == true)
    }
}
