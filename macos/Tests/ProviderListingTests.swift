import Foundation
import Testing

// Failure modes:
// - A provider whose form misses a field it needs, or whose cost is described as another plan's
// - A server of the user's own described as a company's
// - A search that finds nothing for the name the user knows
struct ProviderListingTests {
    @Test(arguments: [
        ("deepseek", "API key"),
        ("azure", "API key, endpoint, and deployments"),
        ("custom", "API key and address"),
        ("claude", "Subscription, through its command-line tool"),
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

    @Test(arguments: [("", true), (" azure ", true), ("microsoft", true), ("groq", false)])
    func test_matches_search_findsNameOrCompany(search: String, expected: Bool) {
        #expect(ProviderListing.fixture("azure").matches(search) == expected)
    }
}
