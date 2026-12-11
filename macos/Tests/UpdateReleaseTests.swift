import Foundation
import Testing

struct UpdateReleaseTests {
    private let api = "https://api.github.com/repos/danielebogo/codexbridge/releases/assets"
    private let downloads = "https://github.com/danielebogo/codexbridge/releases/download/v0.2.0"

    private func release(
        tag: String = "v0.2.0",
        page: String = "https://github.com/danielebogo/codexbridge/releases/tag/v0.2.0",
        feed: String = "https://github.com/danielebogo/codexbridge/releases/download/v0.2.0/appcast.xml",
        state: String = "uploaded",
        archiveState: String = "uploaded",
        archiveName: String = "Codex.Bridge-0.2.0-arm64.zip"
    ) throws -> UpdateRelease {
        let json = #"{"tag_name":"\#(tag)","html_url":"\#(page)","assets":[{"name":"appcast.xml","state":"\#(state)","url":"\#(api)/1","browser_download_url":"\#(feed)"},{"name":"\#(archiveName)","state":"\#(archiveState)","url":"\#(api)/2","browser_download_url":"\#(downloads)/\#(archiveName)"}]}"#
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

    private func offer(
        _ release: UpdateRelease,
        version: String = "0.2.0",
        archive: String?
    ) throws -> UpdateOffer? {
        try UpdateOffer(
            release: release,
            update: VerifiedUpdate(
                version: version,
                archive: archive.flatMap(URL.init(string:))
            ),
            skippedVersion: nil
        )
    }

    @Test func test_offer_archiveUploadedWithTheRelease_isInstallable() throws {
        let release = try release()

        #expect(try offer(release, archive: "\(api)/2") == .installable(version: "0.2.0"))
        #expect(try offer(release, archive: "\(downloads)/Codex.Bridge-0.2.0-arm64.zip") == .installable(version: "0.2.0"))
    }

    @Test func test_offer_archiveThatCannotBeDownloaded_linksToTheRelease() throws {
        let page = UpdateOffer.releaseOnly(version: "0.2.0", page: try release().page)

        #expect(try offer(release(), archive: nil) == page)
        #expect(try offer(release(), archive: "\(api)/99") == page)
        #expect(try offer(release(archiveState: "starter"), archive: "\(api)/2") == page)
        #expect(try offer(release(archiveName: "Codex.Bridge-0.2.0-arm64.dmg"), archive: "\(api)/2") == page)
        #expect(try offer(release(), archive: "\(api)/1") == page)
        #expect(try offer(release(), version: "0.1.9", archive: "\(api)/2") == page)
        #expect(try UpdateOffer(release: release(), update: nil, skippedVersion: nil) == page)
    }

    @Test func test_offer_skippedRelease_hidesOnlyThatRelease() throws {
        let release = try release()
        let page = UpdateOffer.releaseOnly(version: "0.2.0", page: release.page)

        #expect(try UpdateOffer(release: release, update: nil, skippedVersion: "0.2.0") == nil)
        #expect(try UpdateOffer(release: release, update: nil, skippedVersion: "0.1.9") == page)
    }
}
