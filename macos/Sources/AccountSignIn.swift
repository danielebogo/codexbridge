import AppKit

/// Opens a CLI's own sign-in in Terminal and notices when it succeeds.
///
/// The credentials stay with the CLI. This only asks it whether somebody is signed in.
@MainActor
final class AccountSignIn: ObservableObject {
    /// Accounts whose sign-in was opened and has not succeeded yet.
    @Published private(set) var waiting: Set<String> = []

    /// Why the last sign-in of an account could not be opened, by account.
    @Published private var issues: [String: String] = [:]

    /// Knows the server each login belongs to.
    private let hosts: SignInHostStore

    /// Knows the command that signs in.
    private let bridge: BridgeController

    /// Checks the accounts.
    private let monitor: BridgeMonitor

    /// Seconds between checks. Each one launches the CLI.
    private let interval: TimeInterval

    /// Checks made before giving up, which leaves about ten minutes to sign in.
    private let attempts: Int

    /// Opens a script in Terminal.
    private let open: (URL) -> Bool

    /// The running checks, by account.
    private var checks: [String: Task<Void, Never>] = [:]

    /// Prepares sign-ins without opening any.
    init(
        bridge: BridgeController,
        monitor: BridgeMonitor,
        interval: TimeInterval = 4,
        attempts: Int = 150,
        open: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }
    ) {
        self.bridge = bridge
        self.monitor = monitor
        self.interval = interval
        self.attempts = attempts
        self.open = open
        hosts = SignInHostStore(directory: bridge.bridgeHome.appendingPathComponent("sign-in-hosts"))
    }

    /// The server an account's login belongs to, or nil when no sign-in was opened.
    func host(of account: String) -> String? { hosts.host(of: account) }

    /// Why the last sign-in of an account could not be opened, or nil when it opened or none was asked for.
    func issue(of account: String) -> String? { issues[account] }

    /// Opens the sign-in and checks the account until it succeeds. Opening it again restarts the wait.
    ///
    /// An API account has no sign-in: nothing opens, and `issue(of:)` points to its key instead.
    ///
    /// - Parameter host: The server to sign in to, for a tool that can use more than one. Nothing opens when the login
    ///   already belongs to another. Without it, a login returns to its own.
    func start(
        _ account: String,
        host: String? = nil
    ) {
        stop(account)
        if let connection = bridge.connections.first(where: { $0.id == account }), connection.usesApiKey {
            issues[account] = "\(connection.name) uses an API key, not a sign-in. Replace its key in Providers."
            return
        }
        do {
            let server = try host.map { try hosts.bind(account, to: $0) } ?? hosts.host(of: account)
            if let host, server != host {
                issues[account] = "This login signs in to \(server ?? "another host"). Add a separate login for \(host)."
                return
            }
            let command = bridge.signInCommand(
                for: account,
                host: server
            )
            let script = try TerminalCommand.write(
                command.executable,
                arguments: command.arguments
            )
            if !open(script) {
                try? FileManager.default.removeItem(at: script)
                issues[account] = "Could not open Terminal."
                return
            }
        } catch {
            issues[account] = "Could not prepare the sign-in: \(error.localizedDescription)"
            return
        }
        waiting.insert(account)
        checks[account] = Task { await wait(for: account) }
    }

    /// Stops waiting for an account and forgets why its sign-in could not be opened. A sign-in open in Terminal is not affected.
    func stop(_ account: String) {
        checks.removeValue(forKey: account)?.cancel()
        waiting.remove(account)
        issues[account] = nil
    }

    /// Checks an account until it is signed in, the wait is stopped or too much time passes.
    private func wait(for account: String) async {
        for _ in 0..<attempts {
            try? await Task.sleep(for: .seconds(interval))
            if Task.isCancelled { return }
            let state = await monitor.checkAccount(account)
            if Task.isCancelled { return }
            if state == .signedIn { break }
        }
        stop(account)
    }
}
