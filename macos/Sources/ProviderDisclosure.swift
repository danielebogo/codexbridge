import Combine

/// Decides which provider's model list is open beside the panel.
///
/// Delays absorb pointer movement: crossing a row does not open its list, and the list survives the
/// trip from its row across the gap between the two windows.
@MainActor
final class ProviderDisclosure: ObservableObject {
    /// What the pointer can be over while a list is open or about to open.
    enum Target: Equatable {
        /// A provider's row in the panel.
        case row(BridgeProvider.ID)

        /// The open list.
        case list
    }

    /// How long the pointer rests on a row before its list opens.
    private static let openDelay = Duration.milliseconds(80)

    /// How long the pointer rests on another row before its list replaces the open one.
    private static let switchDelay = Duration.milliseconds(200)

    /// How long the list stays open after the pointer leaves.
    private static let closeDelay = Duration.milliseconds(350)

    /// The provider whose list is open.
    @Published private(set) var openProvider: BridgeProvider.ID?

    /// Whether the user opened the list with a click or the keyboard, which keeps it open and gives it focus.
    @Published private(set) var isPinned = false

    /// The delayed change, which the next pointer movement can cancel.
    private(set) var pendingChange: Task<Void, Never>?

    /// What the pointer is over. Entering a row can be reported before leaving the previous one.
    private var hovered: Target?

    /// Waits before a change. Returns early when cancelled.
    private let wait: (Duration) async -> Void

    /// Uses real delays unless tests supply their own.
    init(wait: @escaping (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
        self.wait = wait
    }

    /// Follows the pointer into a row or the list. A pinned list stays until the user chooses or closes it.
    func pointerEntered(_ target: Target) {
        hovered = target
        pendingChange?.cancel()
        guard !isPinned, case .row(let provider) = target, provider != openProvider else { return }
        change(after: openProvider == nil ? Self.openDelay : Self.switchDelay) { $0.open(provider, pinned: false) }
    }

    /// Follows the pointer out of a row or the list.
    func pointerExited(_ target: Target) {
        guard hovered == target else { return }
        hovered = nil
        pendingChange?.cancel()
        if !isPinned { change(after: Self.closeDelay) { $0.close() } }
    }

    /// Opens a provider's list at once and keeps it open. Choosing it again closes it.
    func select(_ provider: BridgeProvider.ID) {
        if isPinned && openProvider == provider {
            close()
        } else {
            open(provider, pinned: true)
        }
    }

    /// Closes the list and forgets the pointer, whose exit may never be reported once the panel is gone.
    func close() {
        pendingChange?.cancel()
        hovered = nil
        isPinned = false
        openProvider = nil
    }

    /// Opens a provider's list in place of any other.
    private func open(
        _ provider: BridgeProvider.ID,
        pinned: Bool
    ) {
        pendingChange?.cancel()
        isPinned = pinned
        openProvider = provider
    }

    /// Replaces the delayed change.
    ///
    /// The task stays on the main actor so that nothing can run between its cancellation check and the change.
    private func change(
        after delay: Duration,
        _ body: @escaping (ProviderDisclosure) -> Void
    ) {
        pendingChange?.cancel()
        pendingChange = Task { [weak self, wait] in
            await wait(delay)
            guard !Task.isCancelled, let self else { return }
            body(self)
        }
    }
}
