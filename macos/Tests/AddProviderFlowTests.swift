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
// - A key called proved although the provider lists its models to anyone
// - Deployments or an address chosen on screen that do not reach the bridge
// - A key typed for Claude that signs in to a plan, or an account created for one that stays after choosing the other
// - A login of one host used for another one typed on screen
// - A login checked here and never added, whose models stay offered after a cancel
// - A chosen model the provider stopped offering, left out without a word
// - An account created with a name typed after the user confirmed another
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

    @Test func test_load_nothingChosenYet_onlyListsProvidersAndTools() async {
        await flow.load()

        #expect(flow.providers?.count == 12)
        #expect(flow.tools?.count == 4)
        #expect(flow.choice == nil)
        #expect(flow.account == nil)
        #expect(fixture.commands.isEmpty)
    }

    @Test func test_load_unreadableList_explains() async {
        fixture.providersAnswer = .init(exitCode: 1, text: "")

        await flow.load()

        #expect(flow.providers == [])
        #expect(flow.issue != nil)
    }

    @Test func test_choose_unusedLogin_isCheckedAtOnce() async {
        await flow.load()

        await flow.choose(.fixture("antigravity"))

        #expect(flow.account == "antigravity")
        #expect(flow.isConnected)
        #expect(!flow.canAddSeparateLogin, "it keeps only one login")
    }

    @Test func test_choose_beforeTheToolsAreKnown_checksTheLoginOnceTheyAre() async {
        await flow.choose(.fixture("antigravity"))
        #expect(flow.account == nil)

        await flow.load()

        #expect(flow.isConnected)
    }

    @Test func test_choose_missingTool_connectsNothing() async {
        await flow.load()

        await flow.choose(.fixture("grok"))

        #expect(flow.account == nil)
        #expect(!flow.canAddSeparateLogin)
    }

    @Test func test_choose_addedLogin_offersOnlyASeparateOne() async {
        await flow.load()

        await flow.choose(.fixture("claude"))

        #expect(flow.account == nil)
        #expect(flow.canAddSeparateLogin)
    }

    @Test func test_startSeparateLogin_unusedLogin_leavesItAlone() async {
        fixture.connections = []
        await services.bridge.refresh()
        await flow.load()
        await flow.choose(.fixture("claude"))
        #expect(flow.account == "claude")

        flow.startSeparateLogin()

        #expect(flow.account == nil)
        #expect(services.monitor.accountStates["claude"] == nil)
    }

    @Test func test_choose_nameAlreadyUsed_offersANumberedOne() async {
        await flow.choose(.fixture("deepseek"))
        flow.apiKey = "sk-test-key"
        await flow.connectApi()
        flow.chosenModels = ["opus"]
        _ = await flow.addModels()
        let second = AddProviderFlow(services: services)

        await second.choose(.fixture("deepseek"))

        #expect(second.accountName == "DeepSeek 2")
    }

    @Test func test_connectApi_azure_passesItsEndpointAndDeployments() async {
        await flow.choose(.fixture("azure"))
        #expect(flow.missingDetail == "Enter the endpoint first.")
        flow.apiBaseUrl = "lab.openai.azure.com"
        #expect(flow.missingDetail == "Enter the API key first.")
        flow.apiKey = "azure-test-key"
        #expect(flow.missingDetail == "Enter the deployments first.")
        flow.modelNames = "gpt-main, gpt-small"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "azure", "Azure OpenAI", "lab.openai.azure.com", "--models", "gpt-main, gpt-small"]])
        #expect(flow.isConnected)
        flow.modelNames = "gpt-main"
        #expect(!flow.isConnected, "the account has the names of the last test")
    }

    @Test func test_connectApi_severalAddresses_passesTheChosenOne() async {
        await flow.choose(.fixture("zai"))
        #expect(flow.apiBaseUrl == "https://api.z.ai/api/paas/v4")
        flow.apiBaseUrl = "https://open.bigmodel.cn/api/paas/v4"
        flow.apiKey = "test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "zai", "Z.ai", "https://open.bigmodel.cn/api/paas/v4"]])
    }

    @Test func test_apiKey_addressOfAnotherServerChosen_isAskedAgain() async {
        await flow.choose(.fixture("zai"))
        flow.apiKey = "test-key"

        flow.apiBaseUrl = "https://api.z.ai/api/coding/paas/v4"
        #expect(flow.apiKey == "test-key", "a plan on the same server")
        flow.apiBaseUrl = "https://open.bigmodel.cn/api/paas/v4"

        #expect(flow.apiKey.isEmpty)
    }

    @Test func test_apiKey_azureHostChangedAfterATest_isAskedAgain() async {
        await flow.choose(.fixture("azure"))
        flow.apiBaseUrl = "lab.openai.azure.com"
        flow.apiKey = "azure-test-key"
        flow.modelNames = "gpt-main"
        await flow.connectApi()

        flow.apiBaseUrl = "other.openai.azure.com"

        #expect(flow.apiKey.isEmpty)
    }

    @Test func test_connectApi_listOpenToAnyone_saysTheKeyIsUnproved() async {
        fixture.unprovedKeys = ["deepseek-deepseek"]
        await flow.choose(.fixture("deepseek"))
        flow.apiKey = "sk-test-key"

        await flow.connectApi()

        #expect(flow.isConnected)
        #expect(flow.isKeyUnproved)
    }

    @Test func test_addModels_defaultLogin_addsOnlyTheChosenOnes() async {
        await flow.load()
        await flow.choose(.fixture("antigravity"))
        #expect(await flow.addModels() == nil)
        flow.chosenModels = ["fable"]

        let account = await flow.addModels()

        #expect(account == "antigravity")
        #expect(fixture.addedModels == [["antigravity", "fable"]])
        await flow.cancel()
        #expect(fixture.accountCommands.isEmpty)
    }

    @Test func test_createAccount_cancelled_removesIt() async throws {
        await flow.load()
        await flow.choose(.fixture("claude"))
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
        await flow.load()
        await flow.choose(.fixture("claude"))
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
        await flow.load()
        await flow.choose(.fixture("claude"))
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
        await flow.choose(.fixture("openrouter"))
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
        await flow.choose(.fixture("nim"))
        flow.apiKey = "nvapi-test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "nim", "NVIDIA NIM"]])
        #expect(fixture.inputs == ["nvapi-test-key"])
    }

    @Test func test_choose_anotherApi_replacesOnlyASuggestedName() async {
        await flow.choose(.fixture("openrouter"))
        await flow.choose(.fixture("nim"))
        #expect(flow.accountName == "NVIDIA NIM")
        await flow.choose(.fixture("custom"))
        #expect(flow.accountName.isEmpty)
        flow.accountName = "Lab"

        await flow.choose(.fixture("nim"))

        #expect(flow.accountName == "Lab")
    }

    @Test func test_connectApi_customEndpoint_passesItsAddress() async {
        await flow.choose(.fixture("custom"))
        flow.accountName = "Lab"
        flow.apiBaseUrl = " https://api.example.com/v1 "
        flow.apiKey = "sk-test-key"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "custom", "Lab", "https://api.example.com/v1"]])
        #expect(flow.account == "custom-lab")
    }

    @Test func test_connect_claudeWithAKey_addsAnAccountApartFromItsLogin() async {
        await flow.load()
        await flow.choose(.fixture("claude"))

        await flow.connect(withKey: true)
        #expect(flow.accountName == "Claude API")
        #expect(flow.missingDetail == "Enter the API key first.")
        flow.apiKey = "sk-ant-test-key"
        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "claude", "Claude API", "--api-key"]])
        #expect(fixture.inputs == ["sk-ant-test-key"])
        #expect(flow.isConnected)
    }

    @Test func test_connect_copilotWithAToken_passesItsHost() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        await flow.connect(withKey: true)
        #expect(flow.missingDetail == "Enter the token first.")
        flow.apiBaseUrl = " acme.ghe.com "
        flow.apiKey = "ghp_classic"
        #expect(flow.keyRefusal != nil)
        #expect(!flow.canConnectApi)
        flow.apiKey = "github_pat_test"

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "copilot", "Copilot token", "acme.ghe.com", "--api-key"]])
        #expect(fixture.inputs == ["github_pat_test"])
        #expect(flow.isConnected)
    }

    @Test func test_apiBaseUrl_changedAfterATestOnTheUsualHost_asksForTheTokenAgain() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        await flow.connect(withKey: true)
        flow.apiKey = "github_pat_test"
        await flow.connectApi()
        #expect(fixture.accountCommands == [["add", "copilot", "Copilot token", "--api-key"]])

        flow.apiBaseUrl = "acme.ghe.com"

        #expect(flow.apiKey.isEmpty)
        #expect(!flow.isConnected)
    }

    @Test func test_connect_backToTheSubscription_removesTheKeyedAccount() async {
        await flow.load()
        await flow.choose(.fixture("claude"))
        await flow.connect(withKey: true)
        flow.accountName = "Paid"
        flow.apiKey = "sk-ant-test-key"
        await flow.connectApi()

        await flow.connect(withKey: false)

        #expect(fixture.accountCommands.last == ["remove", "claude-paid"])
        #expect(flow.apiKey.isEmpty)
        #expect(!flow.isUsingKey)
        #expect(!flow.canConnectApi)
    }

    @Test func test_connect_providerWithoutAKey_staysWithItsLogin() async {
        await flow.load()
        await flow.choose(.fixture("antigravity"))

        await flow.connect(withKey: true)

        #expect(!flow.isUsingKey)
    }

    @Test func test_connect_beforeTheToolIsFound_waitsForIt() async {
        await flow.choose(.fixture("claude"))

        await flow.connect(withKey: true)

        #expect(flow.missingDetail == "Looking for Claude Code…")
    }

    @Test func test_choose_anotherProviderAfterAKey_startsWithItsOwnWay() async {
        await flow.load()
        await flow.choose(.fixture("claude"))
        await flow.connect(withKey: true)

        await flow.choose(.fixture("antigravity"))

        #expect(!flow.isUsingKey)
        #expect(flow.accountName.isEmpty)
    }

    @Test func test_connectApi_testedAgain_replacesTheAccountItCreated() async {
        await flow.choose(.fixture("openrouter"))
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        await flow.connectApi()

        #expect(fixture.accountCommands == [["add", "openrouter", "Work"], ["remove", "openrouter-work"], ["add", "openrouter", "Work"]])
        #expect(flow.account == "openrouter-work")
    }

    @Test func test_connectApi_refusedKey_explainsAndIsRemovedOnCancel() async {
        fixture.signedOutAccounts = ["openrouter-work"]
        await flow.choose(.fixture("openrouter"))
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

    @Test func test_choose_aToolAfterAnApi_removesTheApiAccount() async {
        await flow.choose(.fixture("openrouter"))
        flow.accountName = "Work"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        await flow.choose(.fixture("claude"))

        #expect(fixture.accountCommands.last == ["remove", "openrouter-work"])
        #expect(flow.account == nil)
        #expect(flow.provider == "claude")
    }

    @Test func test_choose_anotherApi_clearsTheKeyAndAddress() async {
        await flow.choose(.fixture("custom"))
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        await flow.choose(.fixture("nim"))

        #expect(flow.apiKey.isEmpty)
        #expect(flow.apiBaseUrl.isEmpty)
    }

    @Test(arguments: ["name", "address", "key"])
    func test_connectApi_detailEditedAfterATest_needsAnotherTest(detail: String) async {
        await flow.choose(.fixture("custom"))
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
        await flow.choose(.fixture("openrouter"))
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
        await flow.choose(.fixture("custom"))
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"
        await flow.connectApi()

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
        #expect(!flow.canConnectApi)
    }

    @Test func test_cancel_twiceDuringRemoval_waitsForTheFirst() async {
        await flow.choose(.fixture("openrouter"))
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
        await flow.choose(.fixture("custom"))
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
        #expect(!flow.canConnectApi)
    }

    @Test func test_connectApi_sameAddressEdited_keepsTheKey() async {
        await flow.choose(.fixture("custom"))
        flow.accountName = "Lab"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.apiKey = "sk-test-key"

        flow.apiBaseUrl = "https://api.example.com/v2"

        #expect(flow.apiKey == "sk-test-key")
    }

    @Test func test_createAccount_afterAFailedCancel_removesTheFirstOneFirst() async throws {
        await flow.load()
        await flow.choose(.fixture("claude"))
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
        await flow.choose(.fixture("custom"))
        flow.accountName = "Lab"
        flow.apiKey = "sk-test-key"
        flow.apiBaseUrl = "https://api.example.com/v1"
        flow.confirmAddress()

        flow.apiBaseUrl = "https://api.other.example/v1"

        #expect(flow.apiKey.isEmpty)
    }

    @Test func test_host_typedForALoginThatAlreadyExists_needsASeparateLogin() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        #expect(flow.isConnected)

        flow.apiBaseUrl = "acme.ghe.com"

        #expect(!flow.isConnected)
        #expect(flow.isLoginForAnotherHost)
        flow.apiBaseUrl = ""
        #expect(flow.isConnected, "an empty host uses the login the tool has")
    }

    @Test func test_host_signedInHereAndThenChanged_needsAnotherLogin() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.apiBaseUrl = "acme.ghe.com"
        flow.startSeparateLogin()
        flow.accountName = "Acme"
        await flow.createAccount()
        await flow.checkAccount()
        #expect(flow.isConnected)

        flow.apiBaseUrl = "other.ghe.com"

        #expect(!flow.isConnected)
        flow.startSeparateLogin()
        #expect(flow.account == nil)
        flow.accountName = "Other" // The bridge gives every account a new identifier, and the fixture makes it from the name.
        await flow.createAccount()
        await flow.checkAccount()
        #expect(flow.isConnected)
        #expect(fixture.accountCommands.map(\.first) == ["add", "remove", "add"])
    }

    @Test func test_host_changedWhileItsSignInIsOpen_neverReusesTheLogin() async {
        fixture.signedOutAccounts = ["copilot", "copilot-acme"]
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.apiBaseUrl = "acme.ghe.com"
        #expect(!flow.isLoginForAnotherHost, "a tool that is signed out can sign in to any host")
        flow.openSignIn()

        flow.apiBaseUrl = "other.ghe.com"
        #expect(flow.isLoginForAnotherHost)
        flow.openSignIn()
        flow.apiBaseUrl = "acme.ghe.com"
        fixture.signedOutAccounts = []
        await flow.checkAccount()

        #expect(flow.isConnected, "the second sign-in must not open, so the login is still the first host's")
    }

    @Test(arguments: ["method", "window"])
    func test_host_signInOpenedBefore_bindsTheLoginAfterAChangeOf(_ change: String) async {
        fixture.signedOutAccounts = ["copilot"]
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.apiBaseUrl = "acme.ghe.com"
        flow.openSignIn()

        var current = flow
        if change == "method" {
            await flow.connect(withKey: true)
            await flow.connect(withKey: false)
        } else {
            await flow.cancel()
            current = AddProviderFlow(services: services)
            await current.load()
            await current.choose(.fixture("copilot"))
        }

        #expect(current.apiBaseUrl == "acme.ghe.com")
        current.apiBaseUrl = "other.ghe.com"
        #expect(current.isLoginForAnotherHost)
        current.openSignIn()
        #expect(services.signIn.host(of: "copilot") == "acme.ghe.com")
    }

    @Test func test_host_writtenInAnotherWay_isTheSameServer() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.startSeparateLogin()
        flow.accountName = "Acme"
        flow.apiBaseUrl = "https://Acme.ghe.com/"
        await flow.createAccount()
        await flow.checkAccount()

        flow.apiBaseUrl = "acme.ghe.com"
        #expect(flow.isConnected)
        #expect(services.signIn.host(of: "copilot-acme") == "acme.ghe.com")
        flow.apiBaseUrl = "https://acme.ghe.com/repo"
        #expect(!flow.isConnected, "a host that cannot be right connects nothing")
    }

    @Test func test_host_thatCannotBeRight_opensNoSignInAndBindsNothing() async {
        fixture.signedOutAccounts = ["copilot"]
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.apiBaseUrl = "acme.example.com"

        flow.openSignIn()

        #expect(flow.hostRefusal == "Enter github.com or a host like company.ghe.com.")
        #expect(services.signIn.waiting.isEmpty)
        flow.apiBaseUrl = "acme.ghe.com"
        #expect(!flow.isLoginForAnotherHost)
        flow.openSignIn()
        #expect(services.signIn.waiting == ["copilot"])
    }

    @Test func test_host_signedInWithAnEmptyOne_isTheProvidersOwn() async {
        await flow.load()
        await flow.choose(.fixture("copilot"))
        flow.startSeparateLogin()
        flow.accountName = "Work"
        await flow.createAccount()
        await flow.checkAccount()

        flow.apiBaseUrl = "github.com"

        #expect(flow.isConnected)
    }

    @Test func test_cancel_loginCheckedButNotAdded_isForgotten() async {
        await flow.load()
        await flow.choose(.fixture("antigravity"))
        #expect(flow.isConnected)

        await flow.cancel()

        #expect(services.monitor.catalogs.allSatisfy { $0.account != "antigravity" })
        #expect(services.monitor.accountStates["antigravity"] == nil)
    }

    @Test func test_addModels_choiceNoLongerOffered_addsNothingAndExplains() async {
        await flow.load()
        await flow.choose(.fixture("antigravity"))
        flow.chosenModels = ["opus", "fable"]
        fixture.catalog = ["opus", "sonnet"]
        await flow.checkAccount()

        let account = await flow.addModels()

        #expect(account == nil)
        #expect(fixture.addedModels.isEmpty)
        #expect(flow.issue == "No longer offered: fable. Check your choice, then add the models again.")
        #expect(flow.chosenModels == ["opus"])
        #expect(await flow.addModels() == "antigravity")
        #expect(fixture.addedModels == [["antigravity", "opus"]])
    }

    @Test func test_createAccount_nameEditedMeanwhile_usesTheConfirmedOne() async {
        await flow.load()
        await flow.choose(.fixture("claude"))
        flow.accountName = "Work"
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let refresh = Task { await services.bridge.refresh() }
        await suspension.reached()
        fixture.beforeAnswer = { _ in }
        let creation = Task { await flow.createAccount() }
        while !flow.isBusy { await Task.yield() }

        flow.accountName = "Personal"
        suspension.release()
        await refresh.value
        await creation.value

        #expect(fixture.accountCommands == [["add", "claude", "Work"]])
        services.signIn.stop("claude-work")
    }
}
