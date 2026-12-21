import Testing

// Failure modes:
// - Adding one model through a command that restores every hidden one
// - A named account's model added to the default login
// - A rename lost because the bridge was busy
// - Connections missing from an older service's status
@MainActor
struct ModelChangeTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    /// A controller that has read one model.
    private let controller: BridgeController

    init() async throws {
        fixture = try BridgeControllerFixture()
        fixture.pickerModels = ["opus"]
        fixture.connections = ["claude"]
        controller = fixture.makeController()
        await controller.refresh()
    }

    @Test func test_addModel_namedAccount_namesItAndTheModel() async {
        await controller.addModel(.init(provider: "claude", connection: "work", model: "fable"))

        #expect(fixture.commands == ["add"])
        #expect(fixture.addedModels == [["work", "fable"]])
    }

    @Test func test_rename_newAndEmptyNames_changeAndRestoreIt() async throws {
        let renamed = await controller.rename(try #require(controller.snapshot?.models.first), to: "Daily")
        #expect(renamed)
        #expect(controller.snapshot?.models.first?.name == "Daily")

        _ = await controller.rename(try #require(controller.snapshot?.models.first), to: "")

        #expect(controller.snapshot?.models.first?.name == "opus")
    }

    @Test func test_rename_duringAnotherOperation_reportsThatItDidNotRun() async throws {
        let model = try #require(controller.snapshot?.models.first)
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let restart = Task { await controller.restart() }
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        let hasRun = await controller.rename(model, to: "Daily")
        suspension.release()
        await restart.value

        #expect(!hasRun)
        #expect(fixture.commands == ["restart"])
    }

    @Test func test_connections_reportedAccounts_ownTheirModels() throws {
        let connection = try #require(controller.connections.first)

        #expect(connection.knownMethod == .cli)
        #expect(controller.models(of: connection).map(\.id) == ["opus"])
        #expect(controller.accountName(of: .init(provider: "claude", model: "x")) == "Claude Code")
        #expect(controller.accountName(of: .init(provider: "future", model: "x")) == "future")
    }
}
