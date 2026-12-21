import Foundation
import Testing

// Failure modes:
// - Missing grant storage during first use.
// - A revoke accidentally removing another chat or provider's permission.
// - An unrelated or substituted file being followed or deleted.
struct FolderGrantStoreTests {
    /// Private container shared only by the steps of one test.
    private let root = URL(fileURLWithPath: "/private/tmp")
        .appendingPathComponent(UUID().uuidString)

    /// Writes a private fixture with the same field names used by the bridge.
    private func fixture(
        _ name: String,
        provider: String = "claude",
        thread: String = "null",
        connection: String? = nil
    ) throws -> URL {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent(String(repeating: name, count: 64) + ".json")
        let json = #"{"provider":"\#(provider)","folder":"/Volumes/Example","threadId":\#(thread)\#(connection.map { #","connection":"\#($0)""# } ?? "")}"#
        try Data(json.utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        return file
    }

    /// Checks that revoking Antigravity for a folder leaves other providers' decisions intact.
    @Test func test_revoke_antigravity_keepsOtherProvidersAndIgnoresUnknownGrants() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FolderGrantStore(directory: root)
        _ = try fixture("a", provider: "antigravity")
        _ = try fixture("b", provider: "claude")
        _ = try fixture("c", provider: "grok")
        _ = try fixture("d", provider: "unknown")
        let grants = try await store.grants()
        let selected = try #require(grants.first { $0.provider == "antigravity" })

        try await store.revoke(selected)
        let remaining = try await store.grants()

        #expect(remaining.map(\.provider) == ["claude", "grok"])
    }

    /// Checks that two accounts of one provider are listed and revoked separately.
    @Test func test_revoke_namedAccount_keepsTheDefaultLoginsGrant() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FolderGrantStore(directory: root)
        _ = try fixture("a")
        _ = try fixture("b", connection: "claude-work")
        let grants = try await store.grants()
        let selected = try #require(grants.first { $0.connection == "claude-work" })

        try await store.revoke(selected)
        let remaining = try await store.grants()

        #expect(grants.count == 2)
        #expect(remaining.map(\.connection) == [nil])
    }

    @Test func test_revoke_keepsOtherGrants() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FolderGrantStore(directory: root)
        let initial = try await store.grants()
        let always = try fixture("a")
        let chat = try fixture("b", thread: #""chat-id""#)
        let grants = try await store.grants()
        let selected = try #require(grants.first { $0.threadId == nil })

        try await store.revoke(selected)
        let remaining = try await store.grants()

        #expect(initial.isEmpty)
        #expect(grants.count == 2)
        #expect(remaining.map(\.threadId) == ["chat-id"])
        #expect(FileManager.default.fileExists(atPath: chat.path))
        #expect(!FileManager.default.fileExists(atPath: always.path))
    }

    @Test func test_revoke_rejectsReplacedFileAndIgnoresUnrelatedEntries() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FolderGrantStore(directory: root)
        let selected = try fixture("c")
        let unrelated = try fixture("z")
        let grants = try await store.grants()
        let grant = try #require(grants.first)

        try FileManager.default.removeItem(at: selected)
        try FileManager.default.createSymbolicLink(at: selected, withDestinationURL: unrelated)

        #expect(grants.count == 1)
        await #expect(throws: (any Error).self) { try await store.revoke(grant) }
        #expect(FileManager.default.fileExists(atPath: unrelated.path))
        #expect(FileManager.default.fileExists(atPath: selected.path))
    }
}
