import Foundation
import Testing

// Failure modes:
// - A provider whose form misses a field it needs, or whose cost is described as another plan's
// - A server of the user's own described as a company's
// - A sign-in that says too little to complete it, or lets the user think an existing login is used
// - A search that finds nothing for the name the user knows
struct ProviderListingTests {
    @Test(arguments: [
        ("deepseek", "API key"),
        ("azure", "API key, endpoint, and deployments"),
        ("custom", "API key and address"),
        ("grok", "Subscription, through its command-line tool"),
        ("claude", "Subscription or API key, through its command-line tool"),
        ("copilot", "Subscription or access token, through its command-line tool"),
    ])
    func test_requirement_eachKind_namesWhatTheFormAsks(id: String, expected: String) {
        #expect(ProviderListing.fixture(id).requirement == expected)
    }

    @Test(arguments: [
        ("azure", "", "Per token, by Microsoft Azure"),
        ("openrouter", "", "From your OpenRouter credit"),
        ("nim", "", "Free, within NVIDIA’s limits"),
        ("custom", "", "By whoever runs the server"),
        ("zai", "https://api.z.ai/api/paas/v4", "Per token, by Z.ai"),
        ("zai", "https://api.z.ai/api/coding/paas/v4", "Included in your Z.ai plan, within its limits"),
    ])
    func test_billingSummary_chosenAddress_saysWhoIsPaid(id: String, address: String, expected: String) {
        #expect(ProviderListing.fixture(id).billingSummary(at: address) == expected)
    }

    @Test func test_keyBillingSummary_claude_saysThePlanIsNotUsed() {
        let claude = ProviderListing.fixture("claude")

        #expect(claude.keyBillingSummary == "Per token, to your Anthropic API account. Your plan is not used.")
        #expect(claude.billingSummary(at: "") == "Included in your Claude Code plan, within its limits")
        #expect(claude.keyPage?.host == "platform.claude.com")
    }

    @Test func test_keyBillingSummary_copilot_staysWithinThePlan() {
        #expect(ProviderListing.fixture("copilot").keyBillingSummary == "Included in your GitHub Copilot plan, within its limits")
    }

    @Test(arguments: [("ghp_classic", true), (" ghp_classic ", true), ("github_pat_fine", false), ("", false)])
    func test_keyRefusal_copilotToken_isOnlyForAClassicOne(token: String, isRefused: Bool) {
        #expect((ProviderListing.fixture("copilot").apiKey?.refusal(of: token) != nil) == isRefused)
        #expect(ProviderListing.fixture("claude").apiKey?.refusal(of: token) == nil)
    }

    @Test(arguments: [
        ("copilot", "GitHub Copilot’s own sign-in opens in Terminal and your browser. Your credentials"),
        ("qoder", "Qoder’s own sign-in opens in Terminal and your browser. This login is only for Codex Bridge, so sign in here even if you already use Qoder in Terminal. Your credentials"),
        ("droid", "Droid opens in Terminal. Type /login to sign in, then close the window. This login is only for Codex Bridge"),
    ])
    func test_signInExplanation_eachKind_saysWhatToDo(id: String, expected: String) {
        #expect(ProviderListing.fixture(id).signInExplanation.hasPrefix(expected))
    }

    @Test func test_warning_onlyAToolThatCanActAlone_hasOne() {
        #expect(ProviderListing.fixture("droid").warning != nil)
        #expect(ProviderListing.fixture("copilot").warning == nil)
    }

    @Test(arguments: [("", true), (" azure ", true), ("microsoft", true), ("groq", false)])
    func test_matches_search_findsNameOrCompany(search: String, expected: Bool) {
        #expect(ProviderListing.fixture("azure").matches(search) == expected)
    }
}
