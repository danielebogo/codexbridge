import Foundation

/// Remembers the server each command-line login belongs to, in files shared with `codexbridge sign-in`.
///
/// The first sign-in opened for a login decides, and nothing changes it later: a Terminal window can finish at any
/// time, even after the app quits, and a login that expired must return to the same server. Each login has its own
/// file, created only when missing, so the app and the command never undo each other's choice.
struct SignInHostStore {
    /// The folder with one file per account, named after it.
    let directory: URL

    /// The server an account belongs to, empty for the provider's own, or nil before its first sign-in.
    func host(of account: String) -> String? {
        try? String(contentsOf: file(of: account), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Ties an account to a server unless it already belongs to one.
    ///
    /// - Returns: Whether this call decided it.
    func bind(
        _ account: String,
        to host: String
    ) throws -> Bool {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            try Data(host.utf8).write(to: file(of: account), options: .withoutOverwriting)
            return true
        } catch CocoaError.fileWriteFileExists {
            return false
        }
    }

    /// Forgets an account's server, for a sign-in that never opened.
    func forget(_ account: String) {
        try? FileManager.default.removeItem(at: file(of: account))
    }

    /// The file of one account.
    private func file(of account: String) -> URL { directory.appendingPathComponent(account) }
}
