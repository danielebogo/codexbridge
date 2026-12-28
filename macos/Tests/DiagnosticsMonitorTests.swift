import Foundation
import Testing

// Failure modes:
// - A report from an older bridge, without CPU or limits, that fails to decode
// - A failed read that empties the page instead of keeping the last report and explaining
// - A stopped bridge that reads as zero use instead of as stopped
// - Samples that grow without bound while the page stays open
// - An export that reports success when the file could not be written
// - Reads that overlap, or one that finishes after the page closed
// - A page opened and closed at once that still reads
// - An export that failed, whose explanation the next read of the page clears
// - An export that outlives the page and fails over the next one
@MainActor
struct DiagnosticsMonitorTests {
    /// What the next read returns.
    private final class Source {
        var report: BridgeDiagnostics?
        var export: Data? = Data(#"{"log":[]}"#.utf8)
        var now = Date(timeIntervalSince1970: 1_000_000)
        var reads = 0
        var duringRead: () async -> Void = {}
        var exports = 0
        var duringExport: () async -> Void = {}
    }

    private let source = Source()

    private func makeMonitor() -> DiagnosticsMonitor {
        DiagnosticsMonitor(
            read: { [source] in
                source.reads += 1
                await source.duringRead()
                return source.report
            },
            export: { [source] in
                source.exports += 1
                await source.duringExport()
                return source.export
            },
            now: { [source] in source.now }
        )
    }

    @Test func test_decode_fullReport_readsResourcesQueuesTurnsAndLimits() throws {
        let report = try JSONDecoder().decode(BridgeDiagnostics.self, from: Data(BridgeDiagnostics.fixtureJSON.utf8))

        #expect(report.running)
        #expect(report.cpu?.percent == 1.8)
        #expect(report.memory?.rssBytes == 192_937_984)
        #expect(report.claude?.running == 1)
        #expect(report.claude?.waiting == 1)
        #expect(report.turns.map(\.pid) == [48211, 48390])
        #expect(report.turns.first?.cpuPercent == 0.4)
        #expect(report.turns.last?.isWaiting == true)
        #expect(report.websockets?.toClient.episodes == 2)
        #expect(report.websockets?.toClient.longestMs == 1200)
        #expect(report.limits?.maxNativeProcesses == 32)
        #expect(report.limits?.bodyTimeoutMs == 30000)
        #expect(report.limits?.maxWebSockets == nil)
    }

    @Test func test_decode_olderBridge_leavesNewFieldsEmpty() throws {
        let json = #"{"running":true,"memory":{"rssBytes":1048576},"claude":{"running":0,"waiting":0},"turns":[],"websockets":{"clients":0,"upstreams":0,"toClient":{"bufferedBytes":0},"toUpstream":{"bufferedBytes":0}}}"#

        let report = try JSONDecoder().decode(BridgeDiagnostics.self, from: Data(json.utf8))

        #expect(report.cpu == nil)
        #expect(report.limits == nil)
        #expect(report.websockets?.toClient.episodes == nil)
    }

    @Test func test_decode_stoppedBridge_isNotRunning() throws {
        let report = try JSONDecoder().decode(BridgeDiagnostics.self, from: Data(#"{"running":false}"#.utf8))

        #expect(!report.running)
        #expect(report.turns.isEmpty)
    }

    @Test func test_refresh_running_keepsTheReportAndASample() async throws {
        let monitor = makeMonitor()
        source.report = try .fixture(cpu: 2.5, megabytes: 200)

        await monitor.refresh()

        #expect(monitor.report?.cpu?.percent == 2.5)
        #expect(monitor.samples.map(\.cpuPercent) == [2.5])
        #expect(monitor.samples.map(\.memoryBytes) == [200 * 1_048_576])
        #expect(monitor.issue == nil)
    }

    @Test func test_refresh_failedRead_keepsTheLastReportAndExplains() async throws {
        let monitor = makeMonitor()
        source.report = try .fixture()
        await monitor.refresh()
        source.report = nil

        await monitor.refresh()

        #expect(monitor.report?.running == true)
        #expect(monitor.issue == "Could not read the bridge’s resources. It may be restarting.")
    }

    @Test func test_refresh_stoppedBridge_addsNoSample() async throws {
        let monitor = makeMonitor()
        source.report = try JSONDecoder().decode(BridgeDiagnostics.self, from: Data(#"{"running":false}"#.utf8))

        await monitor.refresh()

        #expect(monitor.report?.running == false)
        #expect(monitor.samples.isEmpty)
    }

    @Test func test_refresh_overFiveMinutes_dropsOlderSamplesAndKeepsThePeak() async throws {
        let monitor = makeMonitor()
        source.report = try .fixture(cpu: 14)
        await monitor.refresh()
        source.report = try .fixture(cpu: 3)
        source.now += 200
        await monitor.refresh()
        #expect(monitor.peakCPU == 14)

        source.now += 200
        await monitor.refresh()

        #expect(monitor.samples.map(\.cpuPercent) == [3, 3])
        #expect(monitor.peakCPU == 3)
    }

    @Test func test_export_writesTheReport() async throws {
        let monitor = makeMonitor()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }

        let saved = await monitor.export(to: file)

        #expect(saved)
        #expect(try Data(contentsOf: file) == Data(#"{"log":[]}"#.utf8))
    }

    @Test func test_export_unreadable_failsAndExplains() async {
        let monitor = makeMonitor()
        source.export = nil
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")

        let saved = await monitor.export(to: file)

        #expect(!saved)
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(monitor.exportIssue == "Could not create the diagnostics report. See Log.")
    }

    @Test func test_refresh_whileAReadRuns_doesNotReadAgain() async throws {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        source.report = try .fixture()
        source.duringRead = { await suspension.hold() }
        let first = Task { await monitor.refresh() }
        await suspension.reached()

        await monitor.refresh()
        suspension.release()
        await first.value

        #expect(source.reads == 1)
        #expect(monitor.samples.count == 1)
    }

    @Test func test_refresh_finishingAfterStop_isDropped() async throws {
        let monitor = makeMonitor()
        let suspension = MockSuspension()
        source.report = try .fixture()
        source.duringRead = { await suspension.hold() }
        let read = Task { await monitor.refresh() }
        await suspension.reached()

        monitor.stop()
        suspension.release()
        await read.value

        #expect(monitor.report == nil)
        #expect(monitor.samples.isEmpty)
    }

    @Test func test_start_stoppedAtOnce_neverReads() async {
        let monitor = makeMonitor()

        monitor.start()
        monitor.stop()
        for _ in 0..<20 { await Task.yield() }

        #expect(source.reads == 0)
    }

    @Test func test_refresh_afterAFailedExport_keepsItsExplanation() async throws {
        let monitor = makeMonitor()
        source.report = try .fixture()
        source.export = nil
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        _ = await monitor.export(to: file)

        await monitor.refresh()

        #expect(monitor.exportIssue == "Could not create the diagnostics report. See Log.")
        #expect(monitor.issue == nil)
        source.export = Data("{}".utf8)
        #expect(await monitor.export(to: file))
        #expect(monitor.exportIssue == nil)
    }

    @Test func test_export_whileAnotherRuns_doesNothingEvenAfterThePageReopens() async {
        let monitor = makeMonitor()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let suspension = MockSuspension()
        source.duringExport = { await suspension.hold() }
        let first = Task { await monitor.export(to: file) }
        await suspension.reached()
        monitor.stop()
        #expect(monitor.isExporting)

        #expect(await !monitor.export(to: file))
        suspension.release()

        #expect(await first.value)
        #expect(source.exports == 1)
        #expect(!monitor.isExporting)
        #expect(monitor.exportIssue == nil)
    }
}
