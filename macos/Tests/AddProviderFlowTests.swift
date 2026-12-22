import Foundation
import Testing

// Failure modes:
// - Models added without a choice, or before the account is signed in
// - A cancelled account that stays in the configuration
// - A second login offered for a tool that supports one
// - A refused name that loses what the user typed
// - An account added while a status check was running, and silently dropped
// - An API key passed as an argument, where other processes can read it
// - An API account that stays behind after another test, a change of method or a cancel
// - A name suggested for one API that stays after switching to another, or replaces a typed one
// - A key or address typed for one API that is sent to another
// - A connection shown as tested after its name, address or key changed
// - A cancel that closes the sheet although the account it created could not be removed
// - A key tested with one address that is sent to another one
// - A second cancel that closes the sheet before the first one knows whether the account was removed
// - A key typed for one address, then sent to another before any test
// - A second account created while the first could not be removed, which is then left behind
// - A key typed before the address, then sent to another server than the one confirmed
// - A login checked here and never added, whose models stay offered after a cancel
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

    @Test func test_connectApi_openRouter_sendsTheKeyOnlyOnStandardInput() async {
        await flow.choose(method: .openRouter)
        flow.accountName = "OpenRouter"
        flow.apiKey = "sk-test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "openrouter", "OpenRouter"]])
        #expect(fixture.inputs == ["sk-test-key"])
        #expect(flow.account == "openrouter-openrouter")
        #expect(flow.isConnected)
        #expect(flow.offeredModels.map(\.model) == ["opus", "fable"])
    }

    @Test func test_connectApi_nim_usesNvidiasAddressAndSuggestsItsName() async {
        await flow.choose(method: .nim)
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "nvapi-test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "nim", "NVIDIA NIM"]])
        #expect(fixture.inputs == ["nvapi-test-key"])
    }

    @Test func test_chooseMethod_anotherApi_replacesOnlyASuggestedName() async {
        await flow.choose(method: .openRouter)
        await flow.choose(method: .nim)
        #expect(flow.accountName == "NVIDIA NIM")
        await flow.choose(method: .custom)
        #expect(flow.accountName.isEmpty)
        flow.accountName = "Lab"

        await flow.choose(method: .nim)

        #expect(flow.accountName == "Lab")
    }

    @Test func test_connectApi_customEndpoint_passesItsAddress() async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiBaseUrl = " https://api.example.com/v1 "
        flow.apiKey = "sk-test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "custom", "Lab", "https://api.example.com/v1"]])
        #expect(flow.account == "custom-lab")
    }

    @Test func test_connectApi_testedAgain_replacesTheAccountItCreated() async {
        await flow.choose(method: .openRouter)
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "openrouter", "Work"], ["remove", "openrouter-work"], ["add", "openrouter", "Work"]])
        #expect(flow.account == "openrouter-work")
    }

    @Test func test_connectApi_refusedKey_explainsAndIsRemovedOnCancel() async {
        fixture.signedOutAccounts = ["openrouter-work"]
        await flow.choose(method: .openRouter)
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"

        await flow.connectApi()
        #expect(flow.account == "openrouter-work")
        #expect(!flow.isConnected)
        #expect(services.monitor.accountStates["openrouter-work"] == .signedOut)
        await flow.cancel()

        #expect(fixture.accountCommands.last == ["remove", "openrouter-work"])
        #expect(flow.apiKey.isEmpty)
    }

    @Test func test_chooseMethod_backToTheCli_removesTheApiAccount() async {
        await flow.choose(method: .openRouter)
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        await flow.choose(method: .cli)

        #expect(fixture.accountCommands.last == ["remove", "openrouter-work"])
        #expect(flow.account == nil)
        #expect(flow.provider == nil)
    }

    @Test func test_chooseMethod_anotherApi_clearsTheKeyAndAddress() async {
        await flow.choose(method: .custom)
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        await flow.choose(method: .nim)

        #expect(flow.apiKey.isEmpty)
        #expect(flow.apiBaseUrl.isEmpty)
    }

    @Test(arguments: ["name", "address", "key"])
    func test_connectApi_detailEditedAfterATest_needsAnotherTest(detail: String) async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()
        flow.chosenModels = ["opus"]
        #expect(flow.isConnected)

        switch detail {
        case "name": flow.accountName = "Lab 2"
        case "address": flow.apiBaseUrl = "https://api.other.example/v1"
        default: flow.apiKey = "sk-test-other"
        }

        #expect(!flow.isConnected)
        #expect(flow.chosenModels.isEmpty)
    }

    @Test func test_cancel_accountThatCannotBeRemoved_staysOpenAndExplains() async {
        await flow.choose(method: .openRouter)
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()
        fixture.commandExitCode = 1
        fixture.failureText = "Could not write config.json."

        let ended = await flow.cancel()

        #expect(!ended)
        #expect(flow.issue != nil)
        fixture.commandExitCode = 0
        #expect(await flow.cancel())
        #expect(fixture.accountCommands.suffix(2) == [["remove", "openrouter-work"], ["remove", "openrouter-work"]])
    }

    @Test func test_connectApi_addressChangedAfterATest_asksForTheKeyAgain() async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
        #expect(!flow.canConnectApi)
    }

    @Test func test_cancel_twiceDuringRemoval_waitsForTheFirst() async {
        await flow.choose(method: .openRouter)
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()
        let suspension = MockSuspension()
        fixture.beforeAnswer = { arguments in
            if arguments.contains("remove") { await suspension.hold() }
        }
        let first = Task { await flow.cancel() }
        await suspension.reached()

        let second = await flow.cancel()
        suspension.release()
        let ended = await first.value

        #expect(!second)
        #expect(ended)
        #expect(fixture.accountCommands.filter { $0.first == "remove" }.count == 1)
    }

    @Test func test_connectApi_addressChangedBeforeATest_asksForTheKeyAgain() async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
        #expect(!flow.canConnectApi)
    }

    @Test func test_connectApi_sameAddressEdited_keepsTheKey() async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        flow.apiBaseUrl = "https://api.example.com/v2"

        #expect(flow.apiKey == "sk-test-key")
    }

    @Test func test_createAccount_afterAFailedCancel_removesTheFirstOneFirst() async throws {
        await flow.loadTools()
        await flow.choose(try tool("claude"))
        fixture.signedOutAccounts = ["claude-work", "claude-other"]
        flow.accountName = "Work"
        await flow.createAccount()
        fixture.commandExitCode = 1
        #expect(await !flow.cancel())
        fixture.commandExitCode = 0

        flow.accountName = "Other"
        await flow.createAccount()
        await flow.cancel()

        #expect(fixture.accountCommands == [
            ["add", "claude", "Work"],
            ["remove", "claude-work"],
            ["remove", "claude-work"],
            ["add", "claude", "Other"],
            ["remove", "claude-other"],
        ])
    }

    @Test func test_connectApi_keyTypedBeforeAConfirmedAddressThatChanged_asksForTheKeyAgain() async {
        await flow.choose(method: .custom)
        flow.accountName = "Lab"
        flow.apiKey = "sk-test-key"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.confirmAddress()

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
    }

    @Test func test_cancel_loginCheckedButNotAdded_isForgotten() async {
        await flow.loadTools()
        #expect(flow.isConnected)

        await flow.cancel()

        #expect(services.monitor.catalogs.allSatisfy { $0.account != "antigravity" })
        #expect(services.monitor.accountStates["antigravity"] == nil)
    }
}
