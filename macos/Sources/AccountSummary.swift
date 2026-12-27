/// Describes an account in one line.
enum AccountSummary {
    /// The state of an account and which login it uses.
    ///
    /// - Parameter state: What the last check found, or nil before the first one.
    /// - Parameter pausedModels: Models Codex shows that cannot answer while nobody is signed in.
    /// - Parameter isKeyUnproved: Whether the last check could list the models but not prove the key.
    static func text(
        for connection: BridgeConnection,
        state: AccountState?,
        pausedModels: Int,
        isKeyUnproved: Bool
    ) -> String {
        if connection.isPaused { return "Paused by the monthly budget · \(login(of: connection))" }
        if !connection.isEnabled { return "Turned off · \(login(of: connection))" }
        let paused = pausedModels > 0 ? " · \(pausedModels) model\(pausedModels == 1 ? "" : "s") paused" : ""
        if connection.usesApiKey {
            switch state {
            case .signedIn where isKeyUnproved: return "\(login(of: connection)), not verified"
            case .signedIn: return "Connected · \(login(of: connection))"
            case .signedOut: return "\(connection.hasKey == false ? "No API key" : "API key refused")\(paused)"
            case .notInstalled, .failed: return "Could not reach it · \(login(of: connection))"
            case nil: return login(of: connection)
            }
        }
        switch state {
        case .signedIn: return "Signed in · \(login(of: connection))"
        case .signedOut where pausedModels > 0: return "Not signed in · \(pausedModels) model\(pausedModels == 1 ? "" : "s") paused"
        case .signedOut: return "Not signed in"
        case .notInstalled: return "Command-line tool not found"
        case .failed: return "Could not check the sign-in · \(login(of: connection))"
        case nil: return login(of: connection)
        }
    }

    /// Which login an account uses, or whether an API account's key is saved.
    static func login(of connection: BridgeConnection) -> String {
        if connection.usesApiKey { return connection.hasKey == false ? "No API key" : "API key saved" }
        if connection.isDefaultLogin { return "Default login" }
        return "\(BridgeProvider.names[connection.provider] ?? connection.provider), separate login"
    }
}
