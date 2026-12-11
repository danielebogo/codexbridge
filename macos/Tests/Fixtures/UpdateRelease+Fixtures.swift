import Foundation

extension UpdateRelease {
    /// The public download of the release's signed archive.
    static let archive = URL(string: "https://github.com/danielebogo/codexbridge/releases/download/v9999.0.0/Codex.Bridge-9999.0.0-arm64.zip")!

    /// A release newer than any installed version.
    ///
    /// - Parameter hasPackage: Whether its archive has been published.
    static func newer(hasPackage: Bool) throws -> UpdateRelease {
        let asset = #"{"name":"\#(archive.lastPathComponent)","state":"uploaded","url":"https://api.github.com/assets/1","browser_download_url":"\#(archive)"}"#
        let json = #"{"tag_name":"v9999.0.0","html_url":"https://github.com/danielebogo/codexbridge/releases/tag/v9999.0.0","assets":[\#(hasPackage ? asset : "")]}"#
        return try JSONDecoder().decode(UpdateRelease.self, from: Data(json.utf8))
    }
}
