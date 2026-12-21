import Foundation
import Testing

// Failure modes:
// - Models added without a choice, or before the account is signed in
// - A cancelled account that stays in the configuration
// - A second login offered for a tool that supports one
// - A refused name that loses what the user typed
// - An account added while a status check was running, and silently dropped
@MainActor
struct AddProviderFlowTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    /// Services over the fixture, with a Terminal that always opens.
    private let services: AppServices

    /// The steps under test.
    private let flow: AddProviderFlow

    init() async throws {
        fixture = try BridgeControllerFixture()
        fixture.connections = ["claude"]
        fixture.catalog = ["opus", "fable"]
        services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                try? FileManager.default.removeItem(at: $0)
                return true
            }
        )
        await services.bridge.refresh()
        flow = AddProviderFlow(services: services)
    }

    /// The tool of a provider.
    private func tool(_ provider: String) throws -> ProviderTool {
        try #require(flow.tools?.first { $0.provider == provider })
    }

    @Test func test_loadTools_installedAndUnused_isChosenAndChecked() async throws {
        await flow.loadTools()

        #expect(flow.provider == "antigravity")
        #expect(flow.account == "antigravity")
        #expect(flow.isConnected)
        #expect(flow.chosenModels.isEmpty)
        #expect(try flow.canChoose(tool("claude")))
        #expect(try !flow.canChoose(tool("grok")), "it is not installed")
        #expect(fixture.commands.isEmpty)
    }

    @Test func test_canChoose_addedToolWithOneLogin_isFalse() async throws {
        fixture.connections = ["claude", "antigravity"]
        await services.bridge.refresh()
        await flow.loadTools()

        #expect(flow.provider == nil)
        #expect(try !flow.canChoose(tool("antigravity")))
    }

    @Test func test_addModels_defaultLogin_addsOnlyTheChosenOnes() async {
        await flow.loadTools()
        #expect(await flow.addModels() == nil)
        flow.chosenModels = ["fable"]

        let account = await flow.addModels()

        #expect(account == "antigravity")
        #expect(fixture.addedModels == [["antigravity", "fable"]])
        await flow.cancel()
        #expect(fixture.accountCommands.isEmpty)
    }

    @Test func test_createAccount_cancelled_removesIt() async throws {
        await flow.loadTools()
        await flow.choose(try tool("claude"))
        #expect(flow.account == nil)
        fixture.signedOutAccounts = ["claude-work"]
        flow.accountName = "Work"

        await flow.createAccount()
        #expect(flow.account == "claude-work")
        #expect(!flow.isConnected)
        #expect(services.signIn.waiting == ["claude-work"])
        await flow.cancel()

        #expect(fixture.accountCommands == [["add", "claude", "Work"], ["remove", "claude-work"]])
        #expect(services.signIn.waiting.isEmpty)
        #expect(services.bridge.connections.map(\.id) == ["claude"])
    }

    @Test func test_createAccount_refusedName_keepsItAndExplains() async throws {
        await flow.loadTools()
        await flow.choose(try tool("claude"))
        flow.accountName = "Work"
        fixture.commandExitCode = 1
        fixture.failureText = "Another account already uses the name Work. Choose another one."

        await flow.createAccount()

        #expect(flow.issue == fixture.failureText)
        #expect(flow.accountName == "Work")
        #expect(flow.account == nil)
        #expect(services.signIn.waiting.isEmpty)
    }

    @Test func test_createAccount_duringAStatusCheck_waitsForIt() async throws {
        await flow.loadTools()
        await flow.choose(try tool("claude"))
        flow.accountName = "Work"
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let refresh = Task { await services.bridge.refresh() }
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        let creation = Task { await flow.createAccount() }
        await Task.yield()
        suspension.release()
        await refresh.value
        await creation.value

        #expect(flow.account == "claude-work")
    }
}
