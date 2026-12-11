import Testing

@MainActor
struct CatalogDiscoveryTests {
    private let catalogs = [ModelCatalog(provider: "claude", models: [.init(model: "opus", name: "Opus")])]

    @Test func test_discovery_uninterrupted_returnsItsCatalogs() async {
        let catalogs = catalogs

        let result = await CatalogDiscovery().run { catalogs }

        #expect(result == catalogs)
    }

    @Test func test_discovery_cancelledByAUserAction_finishesFirstAndIsDiscarded() async {
        let catalogs = catalogs
        let discovery = CatalogDiscovery()
        var events: [String] = []
        let background = Task {
            await discovery.run {
                events.append("started")
                try? await Task.sleep(for: .seconds(30))
                // A cancelled command takes a moment to exit.
                await Task.detached { try? await Task.sleep(for: .milliseconds(100)) }.value
                events.append("exited")
                return catalogs
            }
        }
        while events.isEmpty { await Task.yield() }

        await discovery.cancel()
        events.append("user action")

        #expect(events == ["started", "exited", "user action"])
        #expect(await background.value == nil)
    }

    @Test func test_discovery_cancelledBySleep_isDiscarded() async {
        let catalogs = catalogs
        let background = Task {
            await CatalogDiscovery().run {
                try? await Task.sleep(for: .seconds(30))
                return catalogs
            }
        }

        background.cancel()

        #expect(await background.value == nil)
    }

    @Test func test_discovery_cancelWithNothingRunning_returns() async {
        await CatalogDiscovery().cancel()
    }
}
