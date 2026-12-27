import Foundation

/// A supported command-line tool, as printed by `app-state.js tools`.
struct ProviderTool: Decodable, Equatable, Identifiable {
    /// The document printed by `app-state.js tools`.
    struct Report: Decodable {
        /// Every supported tool, including those that are not installed.
        let tools: [ProviderTool]
    }

    /// The provider the tool signs in to.
    let provider: String

    /// The name of its command, such as `agy`.
    let command: String

    /// Where the tool is, or nil when it was not found.
    var path: String?

    /// The version it reports, when it answers.
    var version: String?

    /// Whether it can keep several logins apart.
    let multipleAccounts: Bool

    /// The provider, which has one tool.
    var id: String { provider }

    /// The provider's name.
    var name: String { BridgeProvider.names[provider] ?? provider }

    /// The path and version, with the home folder shortened.
    var location: String? {
        guard let path else { return nil }
        return [(path as NSString).abbreviatingWithTildeInPath, version].compactMap { $0 }.joined(separator: " · ")
    }
}
