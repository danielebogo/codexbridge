import SwiftUI
import Testing

// Failure modes:
// - An offer that takes the place of the manual check
// - An offer that only links to the release after its package was published
// - A menu bar app that stays open while a new release is published
// - An automatic check the user turned off, or a manual one blocked with it
// - A version announced again after every check or relaunch, or although the user saw it in the app
// - Repeated panel openings or a manual check during the automatic check interval
// - An older version announced after a newer one, or taken for the last one announced
// - An installation that starts while the bridge changes
@MainActor
struct BridgeUpdatesTests {
    /// Keeps choices out of the real preferences.
    private let defaults = MockUserDefaults()

    /// Whether the release published its package.
    @MainActor
    private final class Publication {
        /// Whether the next check finds the package.
        var hasPackage: Bool

        /// The version published.
        var version = "9999.0.0"

        /// Whether the release can be fetched.
        var isPublished = true

        /// How many times the app checked for updates.
        var checks = 0

        /// Starts with or without a package.
        init(hasPackage: Bool) {
            self.hasPackage = hasPackage
        }
    }

    /// Records announced versions.
    private let notifier = MockBridgeNotifying()

    /// Makes an updater that reads the publication instead of GitHub and Sparkle.
    private func makeUpdates(_ publication: Publication) -> BridgeUpdates {
        BridgeUpdates(
            findRelease: {
                publication.checks += 1
                if !publication.isPublished { throw UpdateFailure.releaseUnavailable }
                return try UpdateRelease.newer(
                    publication.version,
                    hasPackage: publication.hasPackage
                )
            },
            verify: { _ in
                VerifiedUpdate(
                    version: publication.version,
                    archive: publication.hasPackage ? UpdateRelease.archive : nil
                )
            },
            notifier: notifier,
            defaults: defaults
        )
    }

    @Test func test_check_unattended_announcesEachVersionOnce() async {
        let publication = Publication(hasPackage: true)
        notifier.stubbedDelivery = false
        await makeUpdates(publication).check(.launch)
        notifier.stubbedDelivery = true

        let updates = makeUpdates(publication)
        await updates.check(.launch)
        await updates.check(.scheduled, at: ContinuousClock().now.advanced(by: .seconds(3600)))
        await makeUpdates(publication).check(.launch)

        #expect(notifier.notices == Array(repeating: .update(version: "9999.0.0"), count: 2), "the first one was refused")
    }

    @Test(arguments: [BridgeUpdates.Trigger.panelOpened, .manual])
    func test_check_updateSeenInTheApp_isNotAnnounced(_ trigger: BridgeUpdates.Trigger) async {
        let publication = Publication(hasPackage: true)
        await makeUpdates(publication).check(trigger)

        await makeUpdates(publication).check(.launch)

        #expect(notifier.notices.isEmpty)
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
    func test_menu_anyOffer_keepsTheManualCheck(hasPackage: Bool) async throws {
        let publication = Publication(hasPackage: hasPackage)
        let updates = makeUpdates(publication)
        await updates.check(.launch)
        try #require(updates.offer != nil)
        let window = PanelTestWindow(PanelMenu(
            bridge: try BridgeControllerFixture().makeController(),
            updates: updates,
            openSettings: {}
        ))

        // The rows are 28 points tall: Quit and a divider are below Check for Updates.
        try window.click(CGPoint(x: 100, y: 6 + 28 + 9 + 14))
        for _ in 0..<100 where publication.checks < 2 || updates.busy { try await Task.sleep(for: .milliseconds(10)) }

        #expect(publication.checks == 2)
    }

    @Test func test_check_automaticChecksOff_onlyManualCheckRuns() async {
        let publication = Publication(hasPackage: true)
        makeUpdates(publication).checksAutomatically = false
        // A second instance reads the saved choice, as the app does after a relaunch.
        let updates = makeUpdates(publication)

        await updates.check(.launch)
        await updates.check(.panelOpened)
        #expect(publication.checks == 0)
        await updates.check(.manual)

        #expect(publication.checks == 1)
        #expect(updates.offer == .installable(version: "9999.0.0"))
    }

    @Test func test_lastChecked_onlySuccessfulChecks_areRemembered() async {
        let publication = Publication(hasPackage: true)
        publication.isPublished = false
        let updates = makeUpdates(publication)
        await updates.check(.manual)
        #expect(updates.lastChecked == nil)

        publication.isPublished = true
        await updates.check(.manual)

        #expect(updates.lastChecked != nil)
        #expect(makeUpdates(publication).lastChecked == updates.lastChecked)
    }

    @Test func test_check_newerVersionFoundBeforeTheNotice_announcesOnlyThatOne() async throws {
        let publication = Publication(hasPackage: true)
        let updates = makeUpdates(publication)
        let permission = MockSuspension()
        notifier.beforeNotice = { await permission.hold() }
        let launch = Task { await updates.check(.launch) }
        await permission.reached()
        publication.version = "9999.1.0"

        await updates.check(.manual)
        permission.release()
        await launch.value

        #expect(updates.offer?.version == "9999.1.0")
        #expect(notifier.notices.isEmpty, "the user already saw the newer one")
    }

    @Test func test_check_newerVersionFoundDuringDelivery_isNotAnnouncedAgain() async {
        let publication = Publication(hasPackage: true)
        let updates = makeUpdates(publication)
        let delivery = MockSuspension()
        notifier.whileDelivering = { await delivery.hold() }
        let launch = Task { await updates.check(.launch) }
        await delivery.reached()
        notifier.whileDelivering = {}
        publication.version = "9999.1.0"
        await updates.check(.manual)
        delivery.release()
        await launch.value

        await makeUpdates(publication).check(.launch)

        #expect(notifier.notices == [.update(version: "9999.0.0")])
    }

    @Test func test_canInstall_bridgeChanging_waitsForIt() async throws {
        let updates = makeUpdates(Publication(hasPackage: true))
        let fixture = try BridgeControllerFixture()
        let bridge = fixture.makeController()
        await bridge.refresh()
        #expect(!updates.canInstall(over: bridge), "nothing is offered yet")
        await updates.check(.manual)
        #expect(updates.canInstall(over: bridge))
        let suspension = MockSuspension()
        fixture.beforeAnswer = { _ in await suspension.hold() }
        let change = Task { await bridge.connectCodex() }
        await suspension.reached()
        fixture.beforeAnswer = { _ in }

        #expect(!updates.canInstall(over: bridge))
        suspension.release()
        await change.value

        #expect(updates.canInstall(over: bridge))
    }
}
