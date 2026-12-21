import Testing

// Failure modes:
// - A model listed twice because it is both configured and offered, or both new and offered
// - The same model on two accounts merged into one entry
// - A dismissed model that can no longer be found
// - A filter that hides matches in the alias or the account name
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

    /// Two accounts with the same model, a hidden route, a new model and a dismissed one.
    private var entries: [ModelListEntry] {
        ModelListEntry.entries(
            routes: [
                route("opus", model: "opus", alias: "Daily driver"),
                route("work--opus", connection: "work", model: "opus"),
                route("haiku", model: "haiku", visible: false),
            ],
            offered: [offer("opus"), offer("haiku"), offer("fable"), offer("sonnet"), offer("fable", connection: "work")],
            new: [offer("fable"), offer("haiku")]
        )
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
}
