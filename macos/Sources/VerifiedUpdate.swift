import Foundation

/// The update Sparkle found valid in a signed feed.
struct VerifiedUpdate: Equatable {
    /// The version shown to the user.
    let version: String

    /// The archive to download, or nil when the feed only announces the release.
    let archive: URL?
}
