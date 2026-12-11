import Foundation

/// A newer release the panel can present.
enum UpdateOffer: Equatable {
    /// Sparkle accepted the signed feed and can install this version.
    case installable(version: String)

    /// The release exists, but must be downloaded from its GitHub page.
    case releaseOnly(version: String, page: URL)
}
