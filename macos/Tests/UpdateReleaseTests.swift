import Foundation
import Testing

struct UpdateReleaseTests {
    private func release(
        tag: String = "v0.2.0",
        page: String = "https://github.com/danielebogo/codexbridge/releases/tag/v0.2.0",
        feed: String = "https://github.com/danielebogo/codexbridge/releases/download/v0.2.0/appcast.xml",
        state: String = "uploaded"
    ) throws -> UpdateRelease {
        let json = #"{"tag_name":"\#(tag)","html_url":"\#(page)","assets":[{"name":"appcast.xml","state":"\#(state)","browser_download_url":"\#(feed)"}]}"#
        return try JSONDecoder().decode(UpdateRelease.self, from: Data(json.utf8))
    }

    @Test func test_release_publishedFeed_usesItsPublicAddress() throws {
        let release = try release()

        #expect(try release.version() == "0.2.0")
        #expect(release.feed?.absoluteString == "https://github.com/danielebogo/codexbridge/releases/download/v0.2.0/appcast.xml")
    }

    @Test(arguments: [("0.1.9", true), ("0.1.10", false), ("0.1.11", false), ("0.2.0", false)])
    func test_release_installedVersion_isComparedNumerically(installed: String, newer: Bool) throws {
        #expect(try release(tag: "v0.1.10").isNewer(than: installed) == newer)
    }

    @Test func test_release_incompleteFeed_isNotInstallable() throws {
        #expect(try release(state: "starter").feed == nil)
    }

    @Test(arguments: [
        "https://example.com/danielebogo/codexbridge/releases/download/v0.2.0/appcast.xml",
        "http://github.com/danielebogo/codexbridge/releases/download/v0.2.0/appcast.xml",
        "https://github.com/someone/codexbridge/releases/download/v0.2.0/appcast.xml",
    ])
    func test_release_addressOutsideTheRepository_isIgnored(address: String) throws {
        let release = try release(page: address, feed: address)

        #expect(release.feed == nil)
        #expect(release.page.absoluteString == "https://github.com/danielebogo/codexbridge/releases/latest")
    }

    @Test(arguments: ["v1.0", "nightly", "v1.0.0-beta.1"])
    func test_release_unsupportedTag_throws(tag: String) throws {
        let release = try release(tag: tag)

        #expect(throws: UpdateFailure.self) { try release.version() }
    }
}
