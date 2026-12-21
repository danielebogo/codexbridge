/// The state of the bridge service and the actions that apply to it.
///
/// The panel and Settings present the same state, so both read it from here.
struct ServiceStatus: Equatable {
    /// What the service is doing.
    enum Kind {
        /// The first status has not been read yet.
        case checking

        /// The status could not be read.
        case unavailable

        /// No bridge is installed.
        case setupRequired

        /// The bridge answers.
        case running

        /// The user stopped the bridge.
        case stopped

        /// The bridge is not running, although the user did not stop it.
        case notRunning

        /// The bridge runs without answering.
        case notResponding
    }

    /// Something the user can do with the service.
    enum Action {
        /// Installs the bundled bridge.
        case install

        /// Replaces a bridge installed from a checkout.
        case migrate

        /// Starts the bridge and ends an intentional stop.
        case start

        /// Restarts the bridge.
        case restart

        /// Points Codex at the running bridge again.
        case connect

        /// Stops the bridge until the user starts it again. Always asks first.
        case stop
    }

    /// What stopping the bridge interrupts.
    ///
    /// - Parameter activeTurns: Turns running on bridge models. GPT turns also pass through the bridge but are
    ///   not counted, so the number is a minimum.
    static func stopConsequence(activeTurns: Int?) -> String {
        "\(interruption(activeTurns: activeTurns)) Quit and reopen Codex afterward to hide bridge models and use OpenAI directly."
    }

    /// Which turns end when the bridge stops or restarts.
    static func interruption(activeTurns: Int?) -> String {
        guard let activeTurns, activeTurns > 0 else { return "Active Codex turns will be interrupted." }
        return "At least \(activeTurns) active Codex turn\(activeTurns == 1 ? "" : "s") will be interrupted."
    }

    /// How long a stop lasts.
    static let stopDuration = "The bridge stays stopped, even at login, until you start it again."

    /// What the service is doing.
    let kind: Kind

    /// The actions to offer, the recommended one first.
    let actions: [Action]

    /// What to know before using the actions.
    let caption: String?

    /// Describes the service.
    ///
    /// - Parameter installation: Which bridge the LaunchAgent runs.
    /// - Parameter snapshot: The last status read, or nil when there is none.
    /// - Parameter isChecking: Whether a status is being read now.
    /// - Parameter inApplications: Whether the app is where it can set up the service.
    /// - Parameter keepsRunning: Whether launchd starts the bridge at login and after an error.
    init(
        installation: BridgeController.Installation,
        snapshot: BridgeSnapshot?,
        isChecking: Bool,
        inApplications: Bool,
        keepsRunning: Bool
    ) {
        let isStoppedByUser = snapshot?.enabled == false
        kind = Self.kind(
            installation: installation,
            snapshot: snapshot,
            isChecking: isChecking
        )
        switch installation {
        case .missing:
            actions = [.install]
            caption = inApplications ? nil : "Move Codex Bridge to Applications to set up the service."
        case .previous where isStoppedByUser:
            actions = [.start]
            caption = "Start the bridge to migrate it to this app."
        case .previous:
            actions = [.migrate]
            caption = inApplications
                ? "Finish active Codex turns before migrating the bridge."
                : "Move Codex Bridge to Applications to set up the service."
        case .bundled where isStoppedByUser:
            // A bridge that still runs after a stop was requested can be stopped again.
            actions = snapshot?.state == "stopped" ? [.start] : [.start, .stop]
            caption = keepsRunning
                ? "You stopped the bridge, so it won’t start at login until you start it here."
                : "The bridge runs only after you start it. Until then, Codex uses OpenAI directly."
        case .bundled where snapshot?.state == "stopped":
            actions = [.start, .stop]
            caption = nil
        case .bundled where kind == .running && snapshot?.connected == false:
            actions = [.connect, .stop]
            caption = "Codex isn’t set up to use the bridge. Connect it, then quit and reopen Codex."
        case .bundled:
            actions = [.restart, .stop]
            caption = kind == .notResponding
                ? "Restarting interrupts any active Codex turns."
                : "Finish active Codex turns before restarting."
        }
    }

    /// The state in a few words.
    var label: String {
        switch kind {
        case .checking: return "Checking…"
        case .unavailable: return "Status unavailable"
        case .setupRequired: return "Setup required"
        case .running: return "Running"
        case .stopped: return "Stopped"
        case .notRunning: return "Not running"
        case .notResponding: return "Not responding"
        }
    }

    /// Classifies the last status.
    private static func kind(
        installation: BridgeController.Installation,
        snapshot: BridgeSnapshot?,
        isChecking: Bool
    ) -> Kind {
        switch snapshot?.state {
        case "running": return .running
        case "unverified": return .notResponding
        case "stopped":
            if installation == .missing { return .setupRequired }
            return snapshot?.enabled == false ? .stopped : .notRunning
        default: return isChecking ? .checking : .unavailable
        }
    }
}
