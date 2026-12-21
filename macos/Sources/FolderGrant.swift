import Foundation

/// A saved bridge decision, separate from the Mac's own privacy permissions.
struct FolderGrant: Identifiable, Equatable, Sendable {
    /// The opaque file name issued by the bridge, never a project path.
    let id: String

    /// The provider to which the grant applies.
    let provider: String

    /// The named account it is limited to, or nil for the provider's default login.
    var connection: String?

    /// Display-only path. Managing permissions must never open the protected folder.
    let folder: String

    /// A missing chat restriction means the decision applies across chats.
    let threadId: String?
}
