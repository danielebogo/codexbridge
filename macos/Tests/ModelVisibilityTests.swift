import Foundation
import Testing

// Failure modes:
// - A new provider mislabeled as an existing provider
// - A switch that shows or hides every model of the provider
// - A second switch ignored while the first is applied
// - A switch changed back while its first change is applied
// - A failed change that leaves the switch in the wrong position
// - A change started during an unrelated operation
@MainActor
struct ModelVisibilityTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    /// A controller that has read two models, the second one hidden.
    private let controller: BridgeController

    init() async throws {
        fixture = try BridgeControllerFixture()
        fixture.pickerModels = ["opus", "sonnet"]
        fixture.hiddenModels = ["sonnet"]
        controller = fixture.makeController()
        await controller.refresh()
    }

    /// Returns a model by its identifier.
    private func model(_ id: String) throws -> BridgeModel {
        try #require(controller.snapshot?.models.first { $0.id == id })
    }

    @Test func test_providers_groupModelsInTheListedOrder() {
        let models = [("a", "grok"), ("b", "claude"), ("c", "grok"), ("d", "antigravity")]
        let providers = BridgeProvider.grouping(models.map {
            BridgeModel(id: $0.0, name: $0.0, provider: $0.1, model: $0.0, visible: true)
        })

        #expect(providers.map(\.name) == ["Grok", "Claude Code", "Google Antigravity"])
        #expect(providers.map { $0.models.map(\.id) } == [["a", "c"], ["b"], ["d"]])
    }

    @Test func test_visibility_hiddenModel_isShownAloneAndAtOnce() async throws {
        controller.setVisibility(true, of: try model("sonnet"))
        #expect(controller.isVisible(try model("sonnet")))
        await controller.visibilityTask?.value

        #expect(fixture.commands == ["show"])
        #expect(fixture.changedModels == ["sonnet"])
        #expect(try model("sonnet").visible)
        #expect(controller.operation == nil)
    }

    @Test func test_visibility_visibleModel_isHidden() async throws {
        controller.setVisibility(false, of: try model("opus"))
        await controller.visibilityTask?.value

        #expect(fixture.commands == ["hide"])
        #expect(try !model("opus").visible)
    }

    @Test func test_visibility_unchangedModel_runsNothing() async throws {
        controller.setVisibility(true, of: try model("opus"))
        await controller.visibilityTask?.value

        #expect(fixture.commands.isEmpty)
    }

    @Test func test_visibility_changesWhileOneIsApplied_followIt() async throws {
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        controller.setVisibility(true, of: try model("sonnet"))
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        controller.setVisibility(false, of: try model("opus"))
        controller.setVisibility(false, of: try model("sonnet"))
        #expect(controller.isVisible(try model("sonnet")) == false)
        suspension.release()
        await controller.visibilityTask?.value

        #expect(fixture.commands == ["show", "hide", "hide"])
        #expect(fixture.hiddenModels == ["opus", "sonnet"])
        #expect(controller.operation == nil)
    }

    @Test func test_visibility_changeWhileTheStatusIsRead_isNotLost() async throws {
        let suspension = MockSuspension()
        fixture.beforeAnswer = { arguments in
            if arguments.count == 1 { await suspension.hold() }
        }
        controller.setVisibility(true, of: try model("sonnet"))
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        controller.setVisibility(false, of: try model("opus"))
        suspension.release()
        await controller.visibilityTask?.value

        #expect(fixture.commands == ["show", "hide"])
        #expect(try !model("opus").visible)
    }

    @Test func test_visibility_failedChange_revertsAndReportsIt() async throws {
        fixture.commandExitCode = 1

        controller.setVisibility(true, of: try model("sonnet"))
        await controller.visibilityTask?.value

        #expect(!controller.isVisible(try model("sonnet")))
        #expect(controller.issue != nil)
    }

    @Test func test_visibility_duringAnotherOperation_isIgnored() async throws {
        let model = try model("sonnet")
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let restart = Task { await controller.restart() }
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        controller.setVisibility(true, of: model)
        suspension.release()
        await restart.value

        #expect(fixture.commands == ["restart"])
        #expect(!controller.isVisible(model))
    }

    @Test func test_visibility_bridgeFromAnotherCheckout_isIgnored() async throws {
        let fixture = try BridgeControllerFixture(installation: .previous)
        fixture.pickerModels = ["opus"]
        let controller = fixture.makeController()
        await controller.refresh()

        controller.setVisibility(false, of: try #require(controller.snapshot?.models.first))
        await controller.visibilityTask?.value

        #expect(fixture.commands.isEmpty)
    }
}
