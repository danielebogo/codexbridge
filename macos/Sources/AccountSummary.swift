/// Describes an account in one line.
enum AccountSummary {
    /// The state of an account and which login it uses.
    ///
    /// - Parameter state: What the last check found, or nil before the first one.
    /// - Parameter pausedModels: Models Codex shows that cannot answer while nobody is signed in.
    static func text(
        for connection: BridgeConnection,
        state: AccountState?,
        pausedModels: Int
    ) -> String {
        if !connection.isEnabled { return "Turned off · \(login(of: connection))" }
        switch state {
        case .signedIn: return "Signed in · \(login(of: connection))"
        case .signedOut where pausedModels > 0: return "Not signed in · \(pausedModels) model\(pausedModels == 1 ? "" : "s") paused"
        case .signedOut: return "Not signed in"
        case .notInstalled: return "Command-line tool not found"
        case .failed: return "Could not check the sign-in · \(login(of: connection))"
        case nil: return login(of: connection)
        }
    }

    /// Which login an account uses.
    static func login(of connection: BridgeConnection) -> String {
        if connection.isDefaultLogin { return "Default login" }
        return "\(BridgeProvider.names[connection.provider] ?? connection.provider), separate login"
    }
}
