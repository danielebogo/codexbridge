import Foundation

/// Represents the minimum GitHub release metadata required to locate a Sparkle feed.
struct UpdateRelease: Decodable {
    /// An uploaded release attachment, identified by its GitHub REST asset ID.
    struct Asset: Decodable {
        /// The asset ID used to download its authenticated contents.
        let id: Int

        /// The filename shown on the GitHub release.
        let name: String

        /// The upload state reported by GitHub.
        let state: String
    }

    /// The repository tag for the stable release.
    let tag_name: String

    /// The attachments available on the release.
    let assets: [Asset]

    /// The ID of the upload containing the signed Sparkle feed.
    var appcastID: Int? {
        assets.first { $0.name == "appcast.xml" && $0.state == "uploaded" && $0.id > 0 }?.id
    }

    /// Accepts a numeric release tag and removes its optional v prefix.
    func version() throws -> String {
        let version = tag_name.hasPrefix("v") ? String(tag_name.dropFirst()) : tag_name
        guard version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil else {
            throw UpdateFailure.invalidRelease
        }
        return version
    }
}
