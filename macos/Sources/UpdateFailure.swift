import Foundation

/// Failures the menu can report without exposing subprocess output or credentials.
enum UpdateFailure: LocalizedError {
    /// The GitHub CLI is unavailable to the menu bar app.
    case missingGitHubCLI

    /// The CLI could not read the private repository or retrieve authentication.
    case githubAccess

    /// The GitHub release uses a tag the updater cannot compare.
    case invalidRelease

    /// An actionable message shown in the panel.
    var errorDescription: String? {
        switch self {
        case .missingGitHubCLI:
            return "Install the GitHub CLI to check for updates."
        case .githubAccess:
            return "Could not read the GitHub release. Check your gh login and repository access."
        case .invalidRelease:
            return "The latest GitHub release has an unsupported version tag."
        }
    }
}
