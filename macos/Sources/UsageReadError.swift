/// Why the usage record could not be read, in words for the Usage page.
struct UsageReadError: Error, Equatable {
    /// What went wrong and what happens next.
    let message: String
}
