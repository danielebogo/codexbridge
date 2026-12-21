/// What one unattended status check says about the bridge.
enum BridgeHealth: Equatable {
    /// The authenticated health check succeeded.
    case responding

    /// An installed bridge runs without answering.
    case unresponsive

    /// An installed bridge that should be running is not.
    case notRunning

    /// The bridge is absent or was stopped on purpose.
    case notExpected

    /// The check itself failed or overlapped a service change, so it proves nothing.
    case inconclusive

    /// Interprets a status read by the bundled scripts.
    ///
    /// - Parameter installation: The LaunchAgent found on disk.
    /// - Parameter snapshot: The decoded status, including launchd's record of an intentional stop.
    init(
        installation: BridgeController.Installation,
        snapshot: BridgeSnapshot
    ) {
        if installation == .missing {
            self = .notExpected
        } else if snapshot.state == "running" {
            self = .responding
        } else if snapshot.enabled == false {
            self = .notExpected
        } else if snapshot.enabled == nil || snapshot.verifiable != true {
            self = .inconclusive
        } else {
            self = snapshot.state == "stopped" ? .notRunning : .unresponsive
        }
    }
}
