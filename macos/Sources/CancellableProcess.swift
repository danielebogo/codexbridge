import Foundation

/// A subprocess that can be cancelled at any moment, including before it starts.
final class CancellableProcess: @unchecked Sendable {
    /// The configured process. `Process` raises an exception if it is terminated before launching.
    private let process: Process

    /// Guards launching against a cancellation arriving at the same time.
    private let lock = NSLock()

    /// Whether the process was cancelled, launched or not.
    private var cancelled = false

    /// Takes ownership of a configured process that has not been launched.
    init(_ process: Process) {
        self.process = process
    }

    /// Launches the process.
    ///
    /// - Throws: `CancellationError` when the process was already cancelled, or the launch error.
    func run() throws {
        try lock.withLock {
            if cancelled { throw CancellationError() }
            try process.run()
        }
    }

    /// Asks a running process to exit and prevents one that has not started from launching.
    func cancel() {
        lock.withLock {
            cancelled = true
            if process.isRunning { process.terminate() }
        }
    }
}
