import Testing

@MainActor
struct CatalogDiscoveryTests {
    private let report = ModelCatalog.Report(catalogs: [ModelCatalog(provider: "claude", models: [.init(model: "opus", name: "Opus")])])

    @Test func test_discovery_uninterrupted_returnsItsReport() async {
        let report = report

        let result = await CatalogDiscovery().run { report }

        #expect(result == report)
    }

    @Test func test_discovery_cancelledByAUserAction_finishesFirstAndIsDiscarded() async {
        let report = report
        let discovery = CatalogDiscovery()
        var events: [String] = []
        let background = Task {
            await discovery.run {
                events.append("started")
                try? await Task.sleep(for: .seconds(30))
                // A cancelled command takes a moment to exit.
                await Task.detached { try? await Task.sleep(for: .milliseconds(100)) }.value
                events.append("exited")
                return report
            }
        }
        while events.isEmpty { await Task.yield() }

        await discovery.cancel()
        events.append("user action")

        #expect(events == ["started", "exited", "user action"])
        #expect(await background.value == nil)
    }

    @Test func test_discovery_cancelledBySleep_isDiscarded() async {
        let report = report
        let background = Task {
            await CatalogDiscovery().run {
                try? await Task.sleep(for: .seconds(30))
                return report
            }
        }

        background.cancel()

        #expect(await background.value == nil)
    }

    @Test func test_discovery_cancelWithNothingRunning_returns() async {
        await CatalogDiscovery().cancel()
    }
}
