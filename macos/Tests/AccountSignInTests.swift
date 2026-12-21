import Foundation
import Testing

// Failure modes:
// - A path or an account that the shell would interpret
// - A script left behind, or readable by other users
// - Waiting that never ends, or continues after the user gives up
@MainActor
struct AccountSignInTests {
    /// Isolates the controller from the real home and service.
    private let fixture: BridgeControllerFixture

    init() throws {
        fixture = try BridgeControllerFixture()
        fixture.catalog = ["opus"]
    }

    @Test func test_write_unusualArguments_runLiterallyAndDeleteTheScript() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let output = folder.appendingPathComponent("it's $(here)")
        let script = try TerminalCommand.write(
            URL(fileURLWithPath: "/usr/bin/touch"),
            arguments: [output.path]
        )
        let mode = try FileManager.default.attributesOfItem(atPath: script.path)[.posixPermissions] as? Int

        let result = try await AppCommand.run(
            script,
            arguments: [],
            from: folder
        )

        #expect(mode == 0o700)
        #expect(result.exitCode == 0)
        #expect(FileManager.default.fileExists(atPath: output.path))
        #expect(!FileManager.default.fileExists(atPath: script.path))
    }

    @Test func test_start_signInCompletes_stopsWaiting() async throws {
        fixture.signedOutAccounts = ["claude"]
        var scripts: [String] = []
        let services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                scripts.append((try? String(contentsOf: $0, encoding: .utf8)) ?? "")
                try? FileManager.default.removeItem(at: $0)
                return true
            }
        )

        services.signIn.start("claude")
        #expect(services.signIn.waiting == ["claude"])
        #expect(scripts.first?.contains("'sign-in' 'claude'") == true)
        while services.monitor.accountStates["claude"] != .signedOut { try await Task.sleep(for: .milliseconds(5)) }
        #expect(services.signIn.waiting == ["claude"])

        fixture.signedOutAccounts = []
        for _ in 0..<500 where !services.signIn.waiting.isEmpty { try await Task.sleep(for: .milliseconds(5)) }

        #expect(services.signIn.waiting.isEmpty)
        #expect(services.monitor.accountStates["claude"] == .signedIn)
    }

    @Test func test_start_terminalUnavailable_saysSoWithoutWaiting() throws {
        let services = AppServices.isolated(bridge: fixture.makeController())

        services.signIn.start("claude")

        #expect(services.signIn.issue == "Could not open Terminal.")
        #expect(services.signIn.waiting.isEmpty)
    }
}
