/// Runs one background catalog discovery that a user action can end and wait for.
@MainActor
final class CatalogDiscovery {
    /// The discovery in progress.
    private var task: Task<[ModelCatalog]?, Never>?

    /// Runs a discovery and returns its catalogs, or nil when it was cancelled and proves nothing.
    func run(_ read: @escaping @MainActor () async -> [ModelCatalog]?) async -> [ModelCatalog]? {
        let current = Task { await read() }
        task = current
        let catalogs = await withTaskCancellationHandler {
            await current.value
        } onCancel: {
            current.cancel()
        }
        if task == current { task = nil }
        return current.isCancelled ? nil : catalogs
    }

    /// Ends the discovery in progress and returns once its commands have exited.
    func cancel() async {
        task?.cancel()
        _ = await task?.value
    }
}
