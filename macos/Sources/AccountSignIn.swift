import AppKit

/// Opens a CLI's own sign-in in Terminal and notices when it succeeds.
///
/// The credentials stay with the CLI. This only asks it whether somebody is signed in.
@MainActor
final class AccountSignIn: ObservableObject {
    /// Accounts whose sign-in was opened and has not succeeded yet.
    @Published private(set) var waiting: Set<String> = []

    /// The host each account's sign-in was first opened for, or an empty one for the provider's own.
    ///
    /// It never changes, even after the app quits: a Terminal window can finish at any later time, and an account
    /// that signs out must sign in to the same server again.
    @Published private(set) var hosts: [String: String] {
        didSet { defaults.set(hosts, forKey: Self.hostsKey) }
    }

    /// Why the last sign-in could not be opened.
    @Published private(set) var issue: String?

    /// Where the hosts are saved.
    private static let hostsKey = "signInHosts"

    /// Keeps the hosts between launches.
    private let defaults: UserDefaults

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
        defaults: UserDefaults = .standard,
        open: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }
    ) {
        self.bridge = bridge
        self.monitor = monitor
        self.interval = interval
        self.attempts = attempts
        self.open = open
        self.defaults = defaults
        hosts = defaults.object(forKey: Self.hostsKey) as? [String: String] ?? [:]
    }

    /// Opens the sign-in and checks the account until it succeeds. Opening it again restarts the wait.
    ///
    /// An API account has no sign-in: nothing opens, and `issue` points to its key instead.
    ///
    /// - Parameter host: Another server of the provider, for a tool that can sign in to one. An account that was
    ///   opened before keeps its first one.
    func start(
        _ account: String,
        host: String? = nil
    ) {
        stop(account)
        issue = nil
        if let connection = bridge.connections.first(where: { $0.id == account }), connection.usesApiKey {
            issue = "\(connection.name) uses an API key, not a sign-in. Replace its key in Providers."
            return
        }
        let server = hosts[account] ?? host ?? ""
        do {
            let command = bridge.signInCommand(
                for: account,
                host: server.isEmpty ? nil : server
            )
            let script = try TerminalCommand.write(
                command.executable,
                arguments: command.arguments
            )
            if !open(script) {
                try? FileManager.default.removeItem(at: script)
                issue = "Could not open Terminal."
                return
            }
        } catch {
            issue = "Could not prepare the sign-in: \(error.localizedDescription)"
            return
        }
        if hosts[account] == nil { hosts[account] = server }
        waiting.insert(account)
        checks[account] = Task { await wait(for: account) }
    }

    /// Stops waiting for an account. A sign-in open in Terminal is not affected.
    func stop(_ account: String) {
        checks.removeValue(forKey: account)?.cancel()
        waiting.remove(account)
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
