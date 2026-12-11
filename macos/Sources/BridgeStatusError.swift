import Foundation

/// A failed status read, carrying the bundled script's own explanation for the log.
struct BridgeStatusError: LocalizedError {
    /// The script's output.
    let message: String

    /// The text written to the bridge log.
    var errorDescription: String? { message }
}
