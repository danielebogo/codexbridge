import Combine

/// Panel state that outlives a single opening of the popover.
@MainActor
final class BridgePanel: ObservableObject {
    /// Whether Stop Bridge is waiting for confirmation.
    @Published var confirmingStop = false
}
