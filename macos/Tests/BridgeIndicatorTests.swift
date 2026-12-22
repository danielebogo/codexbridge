import Testing

// Failure modes:
// - A less urgent state hiding a more urgent one
// - An outage shown after a single failed check, or hidden while it continues
// - A state announced only by color
@MainActor
struct BridgeIndicatorTests {
    private let bridge = MockBridgeMonitoring()

    private func makeMonitor() -> BridgeMonitor {
        BridgeMonitor(
            bridge: bridge,
            notifier: MockBridgeNotifying(),
            defaults: MockUserDefaults()
        )
    }

    private func check(
        _ monitor: BridgeMonitor,
        _ results: BridgeHealth...
    ) async {
        for result in results {
            bridge.stubbedHealth = result
            await monitor.check()
        }
    }

    @Test func test_indicator_severalStates_showsTheMostUrgent() {
        #expect(BridgeIndicator(isUnresponsive: true, isStopped: true, hasUpdate: true, newModels: 3) == .notResponding)
        #expect(BridgeIndicator(isUnresponsive: false, isStopped: true, hasUpdate: true, newModels: 3) == .stopped)
        #expect(BridgeIndicator(isUnresponsive: false, isStopped: false, hasUpdate: true, newModels: 3) == .update)
        #expect(BridgeIndicator(isUnresponsive: false, isStopped: false, hasUpdate: false, newModels: 3) == .newModels(3))
        #expect(BridgeIndicator(isUnresponsive: false, isStopped: false, hasUpdate: false, newModels: 0) == nil)
    }

    @Test func test_indicator_everyState_isDescribedInWords() {
        #expect(BridgeIndicator.notResponding.label == "Codex Bridge: not responding")
        #expect(BridgeIndicator.stopped.label == "Codex Bridge: stopped")
        #expect(BridgeIndicator.update.label == "Codex Bridge: update available")
        #expect(BridgeIndicator.newModels(1).label == "Codex Bridge: 1 new model")
        #expect(BridgeIndicator.newModels(3).label == "Codex Bridge: 3 new models")
    }

    @Test func test_unresponsive_needsTwoConsecutiveFailures() async {
        let monitor = makeMonitor()

        await check(monitor, .unresponsive)
        #expect(!monitor.isUnresponsive)
        await check(monitor, .inconclusive, .unresponsive)
        #expect(!monitor.isUnresponsive)
        await check(monitor, .unresponsive)

        #expect(monitor.isUnresponsive)
    }

    @Test func test_unresponsive_lastsUntilTheBridgeAnswersOrIsStopped() async {
        let monitor = makeMonitor()
        await check(monitor, .unresponsive, .unresponsive, .inconclusive)
        #expect(monitor.isUnresponsive, "a check that proves nothing does not end the outage")

        await check(monitor, .responding)
        #expect(!monitor.isUnresponsive)
        await check(monitor, .unresponsive, .unresponsive, .notExpected)

        #expect(!monitor.isUnresponsive)
    }

    @Test func test_unresponsive_userActionOrSleep_startsOver() async {
        let monitor = makeMonitor()
        await check(monitor, .unresponsive, .unresponsive)

        bridge.serviceChangeObserver?()
        #expect(!monitor.isUnresponsive)
        await check(monitor, .unresponsive)
        #expect(!monitor.isUnresponsive)
        await check(monitor, .unresponsive)
        #expect(monitor.isUnresponsive)
        monitor.pause()

        #expect(!monitor.isUnresponsive)
    }

    @Test func test_waiting_leavesOutAddedModelsAndTurnedOffAccounts() {
        let models = [
            DiscoveredModel(id: .init(provider: "claude", model: "opus"), name: "Opus"),
            DiscoveredModel(id: .init(provider: "grok", model: "grok-5"), name: "Grok 5"),
            DiscoveredModel(id: .init(provider: "claude", connection: "claude-work", model: "fable"), name: "Fable"),
        ]

        let waiting = models.waiting(
            added: [.init(provider: "claude", model: "opus")],
            disabledAccounts: ["grok"]
        )

        #expect(waiting.map(\.name) == ["Fable"])
    }
}
