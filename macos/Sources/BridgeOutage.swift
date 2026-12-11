/// Decides when consecutive failed checks amount to an outage worth one notification.
struct BridgeOutage {
    /// What the monitor should tell the user after a check.
    enum Event: Equatable {
        /// The bridge failed two checks in a row.
        case began

        /// The bridge answered again or is no longer expected to run.
        case ended
    }

    /// Failed checks in a row since the last check that proved anything else.
    private var failures = 0

    /// Whether the current outage has already been reported.
    private var reported = false

    /// Records one check and returns a change the user has not been told about.
    mutating func record(_ health: BridgeHealth) -> Event? {
        switch health {
        case .unresponsive:
            failures += 1
            guard failures >= 2, !reported else { return nil }
            reported = true
            return .began
        case .inconclusive:
            // The outage may continue, but the two failures must be consecutive.
            failures = 0
            return nil
        case .responding, .notExpected:
            failures = 0
            guard reported else { return nil }
            reported = false
            return .ended
        }
    }

    /// Forgets a partial streak across sleep, when checks stop and the network can be slow to return.
    mutating func pause() {
        failures = 0
    }
}
