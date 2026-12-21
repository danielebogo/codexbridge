/// How the panel and Settings present each action.
extension ServiceStatus.Action {
    /// The label of the action's button.
    var title: String {
        switch self {
        case .install: return "Install Bridge"
        case .migrate: return "Migrate Existing Bridge"
        case .start: return "Start Bridge"
        case .restart: return "Restart"
        case .connect: return "Connect Codex"
        case .stop: return "Stop…"
        }
    }

    /// The SF Symbol on the action's button.
    var symbol: String {
        switch self {
        case .install: return "square.and.arrow.down"
        case .migrate, .restart: return "arrow.triangle.2.circlepath"
        case .start: return "play.fill"
        case .connect: return "link"
        case .stop: return "stop.fill"
        }
    }

    /// Whether the action points the service at this copy of the app, which must then stay in place.
    var needsApplicationsFolder: Bool { self == .install || self == .migrate }
}
