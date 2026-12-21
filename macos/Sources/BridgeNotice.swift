import Foundation

/// What a notification says and opens.
enum BridgeNotice: Equatable {
    /// Models that appeared in a provider catalog.
    case newModels([DiscoveredModel])

    /// The version that was published.
    case update(version: String)

    /// The bridge is not running, although the user did not stop it.
    case stopped

    /// The bridge runs without answering.
    case unresponsive

    /// Codex is not set up to use the running bridge.
    case disconnected

    /// The names of the accounts that are signed out.
    case signIn(accounts: [String])

    /// The first line.
    var title: String {
        switch self {
        case .newModels(let models): return models.count == 1 ? "New model available" : "New models available"
        case .update(let version): return "Codex Bridge \(version) is available"
        case .stopped: return "Codex Bridge stopped unexpectedly"
        case .unresponsive: return "Codex Bridge isn’t responding"
        case .disconnected: return "Codex is disconnected from the bridge"
        case .signIn(let accounts): return "\(Self.list(accounts)) \(accounts.count == 1 ? "needs" : "need") you to sign in"
        }
    }

    /// What it means and what to do.
    var body: String {
        switch self {
        case .newModels(let models):
            return "\(Self.list(models.map(\.name))). Open Settings to add \(models.count == 1 ? "it" : "them") to Codex."
        case .update: return "Open Settings to update."
        case .stopped: return "Bridge models don’t work in Codex until it runs again. Open Codex Bridge to start it."
        case .unresponsive: return "Open Codex Bridge to check its status and log."
        case .disconnected: return "Bridge models are missing from Codex. Open Codex Bridge to connect it again."
        case .signIn(let accounts):
            return "\(accounts.count == 1 ? "Its" : "Their") models don’t answer in Codex until you sign in."
        }
    }

    /// Where a click leads.
    var destination: BridgeDestination {
        switch self {
        case .newModels: return .newModels
        case .update: return .updates
        case .stopped, .unresponsive, .disconnected: return .panel
        case .signIn: return .providers
        }
    }

    /// Joins names in the user's language.
    private static func list(_ names: [String]) -> String {
        names.formatted(.list(type: .and))
    }
}
