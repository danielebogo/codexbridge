/// Decides when consecutive failed checks amount to an outage worth one notification.
///
/// The bridge's own health and Codex's connection to it each have one.
struct BridgeOutage {
    /// What the monitor should tell the user after a check.
    enum Event: Equatable {
        /// Two checks in a row failed.
        case began

        /// The bridge answered again or is no longer expected to run.
        case ended
    }

    /// Failed checks in a row since the last check that proved anything else.
    private var failures = 0

    /// Changes whenever the bridge is seen answering or intentionally stopped, which separates outages.
    private(set) var episode = 0

    /// Whether the user has been notified of the current outage.
    private(set) var reported: Bool

    /// Whether macOS has a notification of this outage it has not accepted or refused yet.
    var isSubmitting = false

    /// Whether a confirmed outage has not been seen to end. Unlike `isConfirmed`, a check that proves nothing keeps it.
    private(set) var isOngoing = false

    /// Whether enough checks have failed in a row to be worth a notification.
    var isConfirmed: Bool { failures >= 2 }

    /// Restores an outage reported before the app relaunched.
    init(reported: Bool = false) {
        self.reported = reported
    }

    /// Records one check and returns a change the user has not been told about.
    ///
    /// An outage keeps returning `began` until `markReported(_:)` confirms that a notification went out.
    mutating func record(_ health: BridgeHealth) -> Event? {
        switch health {
        case .unresponsive, .notRunning:
            failures += 1
            if isConfirmed { isOngoing = true }
            guard isConfirmed, !reported else { return nil }
            return .began
        case .inconclusive:
            // The outage may continue, but the two failures must be consecutive.
            failures = 0
            return nil
        case .responding, .notExpected:
            failures = 0
            isOngoing = false
            episode += 1
            guard reported else { return nil }
            reported = false
            return .ended
        }
    }

    /// Records that the user was notified, which lasts until the outage ends.
    ///
    /// - Parameter reportedEpisode: The value of `episode` when the notification was requested.
    /// - Returns: False when that outage ended while the notification was being delivered.
    mutating func markReported(_ reportedEpisode: Int) -> Bool {
        guard reportedEpisode == episode else { return false }
        reported = true
        return true
    }

    /// Forgets the streak across sleep or a service change, which make earlier failures say nothing about now.
    ///
    /// A reported outage stays reported until the bridge is seen answering or intentionally stopped.
    mutating func pause() {
        failures = 0
        isOngoing = false
    }
}
