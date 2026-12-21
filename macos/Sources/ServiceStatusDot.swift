import SwiftUI

/// The colored dot beside the state of the service. Decorative, because the state is always written out.
struct ServiceStatusDot: View {
    /// The state to show.
    let kind: ServiceStatus.Kind

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
    }

    /// Green while the bridge answers and red when it should but does not.
    private var color: Color {
        switch kind {
        case .running: return .green
        case .notResponding: return .red
        case .notRunning, .unavailable, .setupRequired: return .orange
        case .checking, .stopped: return .secondary.opacity(0.55)
        }
    }
}
