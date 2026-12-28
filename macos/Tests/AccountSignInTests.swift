import Foundation
import Testing

// Failure modes:
// - A path or an account that the shell would interpret
// - A script left behind, or readable by other users
// - Waiting that never ends, or continues after the user gives up
// - Waiting that continues for an account removed in Terminal
// - A past removal cancelling a new sign-in when another account changes
// - A sign-in that could not open, explained under another account or after it opened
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

    @Test(arguments: [("acme.ghe.com", "'sign-in' 'copilot' 'acme.ghe.com'"), (nil, "'sign-in' 'copilot'")])
    func test_start_host_opensThatServer(host: String?, expected: String) {
        var script = ""
        let services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                script = (try? String(contentsOf: $0, encoding: .utf8)) ?? ""
                try? FileManager.default.removeItem(at: $0)
                return true
            }
        )

        services.signIn.start(
            "copilot",
            host: host
        )

        #expect(script.contains(expected))
        #expect(script.contains("acme.ghe.com") == (host != nil))
        services.signIn.stop("copilot")
    }

    @Test func test_forgetAccounts_accountRemovedInTerminal_stopsWaitingForItsSignIn() async throws {
        fixture.connections = ["claude", "claude-work"]
        fixture.signedOutAccounts = ["claude-work"]
        let services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                try? FileManager.default.removeItem(at: $0)
                return true
            }
        )
        await services.bridge.refresh()
        await services.forgetAccounts(missingFrom: try #require(services.bridge.snapshot))
        services.signIn.start("claude-work")
        fixture.connections = ["claude"]
        await services.bridge.refresh()

        await services.forgetAccounts(missingFrom: try #require(services.bridge.snapshot))

        #expect(services.signIn.waiting.isEmpty)
    }

    @Test func test_forgetAccounts_sameRemovalAfterAnotherChange_keepsNewSignInUntilRemovedAgain() async throws {
        fixture.signedOutAccounts = ["claude"]
        let services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                try? FileManager.default.removeItem(at: $0)
                return true
            }
        )
        defer { services.signIn.stop("claude") }
        await services.bridge.refresh()
        var removed = try #require(services.bridge.snapshot)
        removed.removedLogins = ["claude"]
        await services.forgetAccounts(missingFrom: removed)
        fixture.connections = ["claude-work"]
        await services.bridge.refresh()
        var updated = try #require(services.bridge.snapshot)
        updated.removedLogins = ["claude"]

        services.signIn.start("claude")
        await services.forgetAccounts(missingFrom: updated)

        #expect(services.signIn.waiting.contains("claude"))
        var restored = updated
        restored.removedLogins = []
        await services.forgetAccounts(missingFrom: restored)
        await services.forgetAccounts(missingFrom: updated)
        #expect(services.signIn.waiting.isEmpty)
    }

    @Test func test_start_terminalUnavailable_saysSoWithoutWaiting() throws {
        let services = AppServices.isolated(bridge: fixture.makeController())

        services.signIn.start("claude")

        #expect(services.signIn.issue(of: "claude") == "Could not open Terminal.")
        #expect(services.signIn.issue(of: "grok") == nil)
        #expect(services.signIn.waiting.isEmpty)
    }

    @Test func test_start_anotherAccountOpens_keepsTheIssueUntilTheFirstIsTriedAgain() {
        var opens = false
        let services = AppServices.isolated(
            bridge: fixture.makeController(),
            openTerminal: {
                if opens { try? FileManager.default.removeItem(at: $0) }
                return opens
            }
        )
        services.signIn.start("claude")
        opens = true

        services.signIn.start("grok")
        #expect(services.signIn.issue(of: "claude") == "Could not open Terminal.")
        services.signIn.start("claude")

        #expect(services.signIn.issue(of: "claude") == nil)
        #expect(services.signIn.waiting == ["claude", "grok"])
        services.signIn.stop("claude")
        services.signIn.stop("grok")
    }
}
