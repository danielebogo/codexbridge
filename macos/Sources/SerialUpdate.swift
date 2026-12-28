/// Runs an update that waits, such as one that submits a notification, one at a time.
///
/// Two updates that wait at once would each act on a state the other is about to change. A request made during an
/// update runs it once more when it ends, so the last change is always applied.
@MainActor
final class SerialUpdate {
    /// Whether an update is running.
    private var isRunning = false

    /// Whether an update was requested since the last one started.
    private var isRequested = false

    /// Runs an update now, or once more after the one that is running, and then returns at once.
    ///
    /// - Parameter update: The update. Every request must pass the same one, because the running caller repeats its own.
    func run(_ update: () async -> Void) async {
        isRequested = true
        if isRunning { return }
        isRunning = true
        defer { isRunning = false }
        while isRequested {
            isRequested = false
            await update()
        }
    }
}
