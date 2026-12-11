import Foundation
import Testing

@MainActor
struct BridgeHealthTests {
    private func health(
        _ state: String,
        enabled: Bool? = true,
        verifiable: Bool? = true,
        installation: BridgeController.Installation = .bundled
    ) -> BridgeHealth {
        BridgeHealth(
            installation: installation,
            snapshot: BridgeSnapshot(
                state: state,
                port: nil,
                pid: nil,
                revision: nil,
                uptimeSeconds: nil,
                enabled: enabled,
                verifiable: verifiable,
                modelsError: nil,
                models: []
            )
        )
    }

    @Test func test_health_installedBridgeThatDoesNotAnswer_isUnresponsive() {
        #expect(health("stopped") == .unresponsive)
        #expect(health("unverified") == .unresponsive)
        #expect(health("stopped", installation: .previous) == .unresponsive)
    }

    @Test func test_health_stoppedOrMissingBridge_isNotExpected() {
        #expect(health("stopped", enabled: false) == .notExpected)
        #expect(health("unverified", enabled: false) == .notExpected)
        #expect(health("stopped", installation: .missing) == .notExpected)
    }

    @Test func test_health_unreadableLaunchdOrCredentials_isInconclusive() {
        #expect(health("stopped", enabled: nil) == .inconclusive)
        #expect(health("unverified", verifiable: false) == .inconclusive)
    }

    @Test func test_health_verifiedListener_isResponding() {
        #expect(health("running") == .responding)
        #expect(health("running", enabled: nil) == .responding)
    }

    @Test func test_snapshot_unreadableModelConfiguration_stillReportsHealth() throws {
        let json = #"{"state":"stopped","enabled":true,"verifiable":true,"models":[],"modelsError":"unreadable"}"#

        let snapshot = try JSONDecoder().decode(BridgeSnapshot.self, from: Data(json.utf8))

        #expect(BridgeHealth(installation: .bundled, snapshot: snapshot) == .unresponsive)
        #expect(snapshot.modelsError == "unreadable")
    }

    @Test func test_snapshot_statusFromAnOlderScript_stillDecodes() throws {
        let json = #"{"state":"stopped","lines":[],"models":[]}"#

        let snapshot = try JSONDecoder().decode(BridgeSnapshot.self, from: Data(json.utf8))

        #expect(BridgeHealth(installation: .bundled, snapshot: snapshot) == .inconclusive)
    }
}
