import Foundation

/// Represents the public GitHub release metadata required to locate a Sparkle feed.
struct UpdateRelease: Decodable {
    /// An uploaded release attachment.
    struct Asset: Decodable {
        /// The filename shown on the GitHub release.
        let name: String

        /// The upload state reported by GitHub.
        let state: String

        /// The address of the asset in GitHub's API, which names its ID.
        let url: URL

        /// The public download address.
        let browser_download_url: URL
    }

    /// The canonical repository whose GitHub Releases supply Codex Bridge updates.
    private static let repository = "danielebogo/codexbridge"

    /// GitHub's latest published release. It excludes drafts and prereleases.
    static let latest = URL(string: "https://api.github.com/repos/\(repository)/releases/latest")!

    /// The repository tag for the stable release.
    let tag_name: String

    /// The release's public page.
    let html_url: URL

    /// The attachments available on the release.
    let assets: [Asset]

    /// The signed Sparkle feed, when the release has one in the expected place.
    var feed: URL? {
        assets.first { $0.name == "appcast.xml" && $0.state == "uploaded" && Self.isReleaseAddress($0.browser_download_url) }?.browser_download_url
    }

    /// Whether an address is one of this release's uploaded ZIPs, by asset ID or public download.
    ///
    /// A signed feed stays valid after its archive is removed or replaced, so it can't vouch for the download.
    func hasArchive(at address: URL) -> Bool {
        assets.contains {
            $0.state == "uploaded" && $0.name.hasSuffix(".zip")
                && (address == $0.url || (address == $0.browser_download_url && Self.isReleaseAddress(address)))
        }
    }

    /// The page to open in the browser, limited to this repository's releases.
    var page: URL {
        Self.isReleaseAddress(html_url) ? html_url : URL(string: "https://github.com/\(Self.repository)/releases/latest")!
    }

    /// Accepts a numeric release tag and removes its optional v prefix.
    func version() throws -> String {
        let version = tag_name.hasPrefix("v") ? String(tag_name.dropFirst()) : tag_name
        guard version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil else {
            throw UpdateFailure.invalidRelease
        }
        return version
    }

    /// Compares version components as numbers, so 0.1.10 follows 0.1.9.
    func isNewer(than installed: String) throws -> Bool {
        try version().compare(installed, options: .numeric) == .orderedDescending
    }

    /// Keeps release metadata from sending the app or the user to another site.
    private static func isReleaseAddress(_ url: URL) -> Bool {
        url.scheme == "https" && url.host == "github.com" && url.port == nil && url.path.hasPrefix("/\(repository)/releases/")
    }
}
