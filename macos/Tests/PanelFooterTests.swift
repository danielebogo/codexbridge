import AppKit
import SwiftUI
import Testing

// Failure modes:
// - An offer that takes the place of the manual check
// - An offer that only links to the release after its package was published
@MainActor
struct PanelFooterTests {
    /// Whether the release published its package.
    @MainActor
    private final class Publication {
        /// Whether the next check finds the package.
        var hasPackage: Bool

        /// How many times the app checked for updates.
        var checks = 0

        /// Starts with or without a package.
        init(hasPackage: Bool) {
            self.hasPackage = hasPackage
        }
    }

    /// Makes an updater that reads the publication instead of GitHub and Sparkle.
    private func makeUpdates(_ publication: Publication) -> BridgeUpdates {
        BridgeUpdates(
            findRelease: {
                publication.checks += 1
                return try UpdateRelease.newer(hasPackage: publication.hasPackage)
            },
            verify: { _ in
                VerifiedUpdate(
                    version: "9999.0.0",
                    archive: publication.hasPackage ? UpdateRelease.archive : nil
                )
            }
        )
    }

    @Test func test_check_packagePublishedAfterTheRelease_becomesInstallable() async throws {
        let publication = Publication(hasPackage: false)
        let updates = makeUpdates(publication)
        await updates.check(.launch)
        try #require(updates.offer == .releaseOnly(version: "9999.0.0", page: try UpdateRelease.newer(hasPackage: false).page))

        publication.hasPackage = true
        await updates.check(.manual)

        #expect(updates.offer == .installable(version: "9999.0.0"))
    }

    @Test(arguments: [false, true])
    func test_footer_anyOffer_keepsTheManualCheck(hasPackage: Bool) async throws {
        let publication = Publication(hasPackage: hasPackage)
        let updates = makeUpdates(publication)
        await updates.check(.launch)
        try #require(updates.offer != nil)
        let window = PanelTestWindow(PanelFooter(
            bridge: try BridgeControllerFixture().makeController(),
            updates: updates
        ))

        try window.click(CGPoint(x: 60, y: 20))
        for _ in 0..<100 where publication.checks < 2 || updates.busy { try await Task.sleep(for: .milliseconds(10)) }

        #expect(publication.checks == 2)
    }
}
