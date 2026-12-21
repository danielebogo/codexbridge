import Foundation

/// A newer release the panel can present.
enum UpdateOffer: Equatable {
    /// Sparkle accepted the signed feed and can install this version.
    case installable(version: String)

    /// The release exists, but must be downloaded from its GitHub page.
    case releaseOnly(version: String, page: URL)

    /// The version offered.
    var version: String {
        switch self {
        case .installable(let version), .releaseOnly(let version, _): return version
        }
    }

    /// Chooses the action a newer release supports.
    ///
    /// - Parameter update: What Sparkle verified in the release's feed, if anything.
    /// - Parameter skippedVersion: The release the user skipped. Later releases are still offered.
    /// - Returns: Nil for a skipped release.
    /// - Throws: `UpdateFailure.invalidRelease` when the release has no usable version.
    init?(
        release: UpdateRelease,
        update: VerifiedUpdate?,
        skippedVersion: String?
    ) throws {
        let version = try release.version()
        if version == skippedVersion { return nil }
        if let update, update.version == version, let archive = update.archive, release.hasArchive(at: archive) {
            self = .installable(version: version)
        } else {
            self = .releaseOnly(version: version, page: release.page)
        }
    }
}
