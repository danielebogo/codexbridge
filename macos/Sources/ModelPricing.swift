import Foundation

/// What a model costs through one route, in US dollars per million tokens, as the provider lists it.
///
/// Only API routes report prices. A command-line tool runs on the user's subscription.
struct ModelPricing: Decodable, Equatable {
    /// Dollars per million prompt tokens.
    let input: Double

    /// Dollars per million generated tokens.
    let output: Double

    /// Whether the route lists the model at no cost. Free endpoints may record prompts.
    var isFree: Bool { input == 0 && output == 0 }

    /// Both prices, such as `$0.40 / $1.60`, or `Free`.
    var summary: String { isFree ? "Free" : "\(dollars(input)) / \(dollars(output))" }

    /// Both prices with their direction, such as `$0.40 in · $1.60 out`, or `Free`.
    var detail: String { isFree ? "Free" : "\(dollars(input)) in · \(dollars(output)) out" }

    /// A price in dollars, keeping up to four decimals so fractions of a cent stay visible.
    private func dollars(_ value: Double) -> String {
        value.formatted(.currency(code: "USD").precision(.fractionLength(2...4)).locale(Locale(identifier: "en_US")))
    }
}
