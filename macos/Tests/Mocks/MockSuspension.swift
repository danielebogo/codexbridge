/// Holds an asynchronous call at a known point until the test lets it continue.
@MainActor
final class MockSuspension {
    /// Resumes the held call.
    private var held: CheckedContinuation<Void, Never>?

    /// Resumes a test waiting for the call to arrive.
    private var waiting: CheckedContinuation<Void, Never>?

    /// Holds the calling task. Each suspension holds one call.
    func hold() async {
        await withCheckedContinuation { continuation in
            held = continuation
            waiting?.resume()
            waiting = nil
        }
    }

    /// Returns once a call is being held.
    func reached() async {
        if held != nil { return }
        await withCheckedContinuation { waiting = $0 }
    }

    /// Lets the held call continue.
    func release() {
        held?.resume()
        held = nil
    }
}
