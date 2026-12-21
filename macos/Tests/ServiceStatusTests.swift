import Foundation
import Testing

// Failure modes:
// - An intentional stop shown as a fault, or a fault shown as an intentional stop
// - Controls that do not apply to the installation
// - A stopped bridge that still runs and can no longer be stopped
@MainActor
struct ServiceStatusTests {
    /// Describes a service in the given state.
    private func status(
        _ state: String?,
        enabled: Bool? = true,
        installation: BridgeController.Installation = .bundled,
        isChecking: Bool = false,
        inApplications: Bool = true,
        connected: Bool? = nil,
        keepsRunning: Bool = true
    ) throws -> ServiceStatus {
        let snapshot = try state.map {
            let enabled = enabled.map { "\($0)" } ?? "null"
            let connected = connected.map { "\($0)" } ?? "null"
            return try JSONDecoder().decode(
                BridgeSnapshot.self,
                from: Data(#"{"state":"\#($0)","enabled":\#(enabled),"connected":\#(connected),"models":[]}"#.utf8)
            )
        }
        return ServiceStatus(
            installation: installation,
            snapshot: snapshot,
            isChecking: isChecking,
            inApplications: inApplications,
            keepsRunning: keepsRunning
        )
    }

    @Test func test_interruption_reportedTurns_areAMinimum() {
        #expect(ServiceStatus.interruption(activeTurns: nil) == "Active Codex turns will be interrupted.")
        #expect(ServiceStatus.interruption(activeTurns: 0) == "Active Codex turns will be interrupted.")
        #expect(ServiceStatus.interruption(activeTurns: 1) == "At least 1 active Codex turn will be interrupted.")
        #expect(ServiceStatus.interruption(activeTurns: 2) == "At least 2 active Codex turns will be interrupted.")
    }

    @Test func test_port_onlyPlainNumbersInRange_areAccepted() {
        for text in ["", "80", "1023", "65536", "+2000", "18 787", "18.787", "٢٠٠٠", "abc"] {
            #expect(PortRow.port(from: text) == nil)
        }
        #expect(PortRow.port(from: "1024") == 1024)
        #expect(PortRow.port(from: "65535") == 65535)
    }

    @Test func test_kind_eachState_isTheApprovedOne() throws {
        #expect(try status("running").kind == .running)
        #expect(try status("unverified").kind == .notResponding)
        #expect(try status("stopped").kind == .notRunning)
        #expect(try status("stopped", enabled: nil).kind == .notRunning)
        #expect(try status("stopped", enabled: false).kind == .stopped)
        #expect(try status("stopped", installation: .missing).kind == .setupRequired)
        #expect(try status(nil).kind == .unavailable)
        #expect(try status(nil, isChecking: true).kind == .checking)
    }

    @Test func test_actions_bundledBridge_followItsState() throws {
        #expect(try status("running").actions == [.restart, .stop])
        #expect(try status("unverified").actions == [.restart, .stop])
        #expect(try status("stopped").actions == [.start, .stop])
        #expect(try status("stopped", enabled: false).actions == [.start])
        #expect(try status("running", enabled: false).actions == [.start, .stop])
    }

    @Test func test_actions_codexNotUsingARunningBridge_offerToConnectIt() throws {
        #expect(try status("running", connected: false).actions == [.connect, .stop])
        #expect(try status("running", connected: true).actions == [.restart, .stop])
        #expect(try status("unverified", connected: false).actions == [.restart, .stop])
        #expect(try status("running", enabled: false, connected: false).actions == [.start, .stop])
    }

    @Test func test_actions_otherInstallations_offerSetup() throws {
        #expect(try status("stopped", installation: .missing).actions == [.install])
        #expect(try status("running", installation: .previous).actions == [.migrate])
        #expect(try status("stopped", enabled: false, installation: .previous).actions == [.start])
    }

    @Test func test_caption_bridgeStartedOnlyByTheUser_doesNotSayTheyStoppedIt() throws {
        let caption = try status("stopped", enabled: false, keepsRunning: false).caption

        #expect(caption == "The bridge runs only after you start it. Until then, Codex uses OpenAI directly.")
        #expect(try status("stopped", enabled: false).caption != caption)
    }

    @Test func test_caption_outsideApplications_explainsWhatToDo() throws {
        let caption = try status("stopped", installation: .missing, inApplications: false).caption

        #expect(caption == "Move Codex Bridge to Applications to set up the service.")
    }
}
