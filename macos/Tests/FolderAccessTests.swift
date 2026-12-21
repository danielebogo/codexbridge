import Foundation
import Testing

// Failure modes:
// - A permission replaced since it was listed revoked in its place
// - Revoke All that stops at the first permission it cannot remove
// - A list that disappears when a later read fails
@MainActor
struct FolderAccessTests {
    /// Private container of one test.
    private let root = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)

    /// Saves a permission as the bridge does.
    private func save(
        _ name: String,
        folder: String
    ) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent(String(repeating: name, count: 64) + ".json")
        try Data(#"{"provider":"claude","folder":"\#(folder)","threadId":null}"#.utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    @Test func test_revoke_severalPermissions_removesAllButTheOneThatChanged() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        for (name, folder) in [("a", "/A"), ("b", "/B"), ("c", "/C")] {
            try save(
                name,
                folder: folder
            )
        }
        let access = FolderAccess(store: FolderGrantStore(directory: root))
        await access.refresh()
        try save(
            "a",
            folder: "/Replaced"
        )

        await access.revoke(access.grants)

        #expect(access.grants.map(\.folder) == ["/Replaced"])
        #expect(access.issue != nil)
        #expect(!access.isBusy)
    }

    @Test func test_refresh_failedRead_keepsTheLastListAndExplains() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        try save(
            "a",
            folder: "/A"
        )
        let access = FolderAccess(store: FolderGrantStore(directory: root))
        await access.refresh()
        try FileManager.default.removeItem(at: root)
        try Data().write(to: root)

        await access.refresh()

        #expect(access.grants.map(\.folder) == ["/A"])
        #expect(access.issue != nil)
    }
}
