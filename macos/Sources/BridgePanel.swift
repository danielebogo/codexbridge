import Combine

/// Panel state that outlives a single opening of the popover.
@MainActor
final class BridgePanel: ObservableObject {
    /// The visible section, set by the picker or by the notification that opened the panel.
    @Published var section: BridgeSection = .bridge

    /// Whether Stop Bridge is waiting for confirmation.
    @Published var confirmingStop = false

    /// Rechecks saved grants on each opening even when the same tab remains selected.
    @Published var opening = 0
}
