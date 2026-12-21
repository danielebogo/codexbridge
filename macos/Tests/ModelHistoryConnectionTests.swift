import Foundation
import Testing

// Failure modes:
// - A second account's catalog withdrawing or repeating the first account's news
// - A model added through one account hiding the same model on another
// - History saved by 0.2.2 becoming unreadable
struct ModelHistoryConnectionTests {
    private func catalog(
        connection: String? = nil,
        _ models: String...
    ) -> ModelCatalog {
        ModelCatalog(
            provider: "claude",
            connection: connection,
            models: models.map { .init(model: $0, name: $0) }
        )
    }

    @Test func test_record_twoAccounts_keepSeparateBaselines() {
        var history = ModelHistory()
        _ = history.record([catalog("opus"), catalog(connection: "claude-work", "opus", "fable")], added: [])

        let fresh = history.record(
            [catalog("opus", "fable"), catalog(connection: "claude-work", "opus", "fable")],
            added: [.init(provider: "claude", connection: "claude-work", model: "fable")]
        )

        #expect(fresh.map(\.id) == [.init(provider: "claude", model: "fable")])
        #expect(history.unseen == fresh)
    }

    @Test func test_decode_historyFromAnEarlierVersion_keepsItsModels() throws {
        let saved = #"{"known":{"claude":["opus"]},"unseen":[{"id":{"provider":"claude","model":"fable"},"name":"Fable"}]}"#

        let history = try JSONDecoder().decode(ModelHistory.self, from: Data(saved.utf8))

        #expect(history.unseen.map(\.id) == [.init(provider: "claude", model: "fable")])
        #expect(history.known == ["claude": ["opus"]])
    }

    @Test func test_decode_reportWithNamedAccount_identifiesIt() throws {
        let report = #"{"catalogs":[{"provider":"claude","models":[]},{"provider":"claude","connection":"claude-work","models":[]}]}"#

        let catalogs = try JSONDecoder().decode(ModelCatalog.Report.self, from: Data(report.utf8)).catalogs

        #expect(catalogs.map(\.connection) == [nil, "claude-work"])
    }
}
