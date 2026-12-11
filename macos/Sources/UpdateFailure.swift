import Foundation

/// Failures the menu can report without exposing response contents.
enum UpdateFailure: LocalizedError {
    /// GitHub did not return the latest release.
    case releaseUnavailable

    /// The GitHub release uses a tag the updater cannot compare.
    case invalidRelease

    /// An actionable message shown in the panel.
    var errorDescription: String? {
        switch self {
        case .releaseUnavailable:
            return "Could not reach GitHub to check for updates. Try again later."
        case .invalidRelease:
            return "The latest GitHub release has an unsupported version tag."
        }
    }
}
