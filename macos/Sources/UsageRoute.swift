/// What one route used on one day, as the bridge counts it in `usage.json`. Counts only: no prompts or replies.
struct UsageRoute: Decodable, Equatable {
    /// The provider, such as `claude` or `openrouter`.
    let provider: String

    /// The account the route uses. A provider's default login uses the provider's own name.
    let connection: String

    /// The provider's own model identifier.
    let model: String

    /// The route's name in Codex when it last ran.
    let name: String

    /// Who pays for it: `subscription`, `metered`, `credits` or `free`.
    let billing: String

    /// Requests that ended, whatever the outcome.
    let turns: Int

    /// Requests that ended with an error.
    let failed: Int

    /// Requests that ended without a reply, usually because Codex cancelled them.
    let incomplete: Int

    /// Requests that finished without the provider saying what they used.
    let withoutUsage: Int

    /// Prompt tokens read without a cache.
    let input: Int

    /// Generated tokens.
    let output: Int

    /// Prompt tokens read from the provider's cache.
    let cacheRead: Int

    /// Prompt tokens written to the provider's cache.
    let cacheWrite: Int

    /// Dollars that paid requests cost, as reported by the provider or estimated from the route's price.
    let cost: Double

    /// Paid requests whose cost is unknown, because the route has no price.
    let unpriced: Int
}
