import Combine

/// The saved folder permissions shown in Settings, without opening the folders themselves.
@MainActor
final class FolderAccess: ObservableObject {
    /// The last permissions read. Kept on screen when a later read fails.
    @Published private(set) var grants: [FolderGrant] = []

    /// Whether a read or a revocation is in progress.
    @Published private(set) var isBusy = false

    /// An actionable error for the most recent action.
    @Published private(set) var issue: String?

    /// Reads and removes the permissions.
    private let store: FolderGrantStore

    /// Uses the bridge's own permissions unless tests supply another folder.
    init(store: FolderGrantStore = FolderGrantStore()) {
        self.store = store
    }

    /// Reads the permissions again.
    func refresh() async {
        await revoke([])
    }

    /// Revokes permissions, then reads the list again because the bridge can change it at any time.
    ///
    /// - Parameter revoked: The permissions as the user saw them. One that changed since is left alone.
    func revoke(_ revoked: [FolderGrant]) async {
        if isBusy { return }
        isBusy = true
        defer { isBusy = false }
        issue = nil
        for grant in revoked {
            do {
                try await store.revoke(grant)
            } catch {
                issue = "Couldn’t revoke every permission. Check the list and try again."
            }
        }
        do {
            grants = try await store.grants()
        } catch {
            issue = "Couldn’t load permissions. Check the bridge folder and try again."
        }
    }
}
