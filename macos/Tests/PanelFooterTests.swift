import AppKit
import SwiftUI
import Testing

// Failure modes:
// - An offer that takes the place of the manual check
// - An offer that only links to the release after its package was published
// - A menu bar app that stays open while a new release is published
// - Repeated panel openings or a manual check during the automatic check interval
@MainActor
struct PanelFooterTests {
    /// Whether the release published its package.
    @MainActor
    private final class Publication {
        /// Whether the next check finds the package.
        var hasPackage: Bool

        /// Whether the release can be fetched.
        var isPublished = true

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
                if !publication.isPublished { throw UpdateFailure.releaseUnavailable }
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

    /// Finds an update on reopening the panel without restarting the process.
    @Test func test_check_panelReopenedAfterPublication_offersTheUpdateAutomatically() async {
        let publication = Publication(hasPackage: true)
        publication.isPublished = false
        let updates = makeUpdates(publication)
        let launched = ContinuousClock().now
        await updates.check(.launch, at: launched)
        #expect(updates.offer == nil)

        publication.isPublished = true
        await updates.check(.panelOpened, at: launched.advanced(by: .seconds(60)))

        #expect(publication.checks == 2)
        #expect(updates.offer == .installable(version: "9999.0.0"))
    }

    /// Keeps opening the panel cheap without holding back an explicit check.
    @Test func test_check_recentAutomaticCheck_onlyManualCheckFetchesAgain() async {
        let publication = Publication(hasPackage: true)
        let updates = makeUpdates(publication)
        let launched = ContinuousClock().now
        await updates.check(.launch, at: launched)

        let reopened = launched.advanced(by: .seconds(59))
        await updates.check(.panelOpened, at: reopened)
        #expect(publication.checks == 1)
        await updates.check(.manual, at: reopened)

        #expect(publication.checks == 2)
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
