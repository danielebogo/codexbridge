/// The one state worth marking on the menu bar icon.
enum BridgeIndicator: Equatable {
    /// The bridge failed two checks in a row.
    case notResponding

    /// The user stopped the bridge.
    case stopped

    /// A newer version of the app is available.
    case update

    /// Providers offer models the user has neither added nor dismissed.
    case newModels(Int)

    /// Chooses the most urgent state, or nil when nothing needs attention.
    ///
    /// - Parameter isUnresponsive: Whether an outage is confirmed, rather than suspected after one failure.
    /// - Parameter isStopped: Whether launchd records an intentional stop.
    /// - Parameter hasUpdate: Whether the panel offers a newer version.
    /// - Parameter newModels: How many new models are waiting for a decision.
    init?(
        isUnresponsive: Bool,
        isStopped: Bool,
        hasUpdate: Bool,
        newModels: Int
    ) {
        if isUnresponsive {
            self = .notResponding
        } else if isStopped {
            self = .stopped
        } else if hasUpdate {
            self = .update
        } else if newModels > 0 {
            self = .newModels(newModels)
        } else {
            return nil
        }
    }

    /// Describes the state in the tooltip and to VoiceOver, because its color alone does not.
    var label: String {
        switch self {
        case .notResponding: return "Codex Bridge: not responding"
        case .stopped: return "Codex Bridge: stopped"
        case .update: return "Codex Bridge: update available"
        case .newModels(let count): return "Codex Bridge: \(count) new model\(count == 1 ? "" : "s")"
        }
    }
}
