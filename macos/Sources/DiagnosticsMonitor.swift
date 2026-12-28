import Foundation

/// Reads the bridge's resources while the Advanced page is open, and saves diagnostics reports.
///
/// Reads stop when the page closes, so an idle app adds nothing to the bridge's load.
@MainActor
final class DiagnosticsMonitor: ObservableObject {
    /// Seconds between reads while the page is open.
    static let interval: TimeInterval = 5

    /// Seconds of samples the sparklines show.
    static let window: TimeInterval = 300

    /// The last report read, or nil before the first successful read.
    @Published private(set) var report: BridgeDiagnostics?

    /// Resource use over the last five minutes, oldest first.
    @Published private(set) var samples: [DiagnosticsSample] = []

    /// Why the last read failed, or nil after a successful one.
    @Published private(set) var issue: String?

    /// Why the last export failed. The reads that follow keep it; the next export or closing the page clears it.
    @Published private(set) var exportIssue: String?

    /// Whether a report is being exported, also after the page closed, so that a second export never overlaps it.
    @Published private(set) var isExporting = false

    /// Reads the report, or nil when it could not be read.
    private let read: () async -> BridgeDiagnostics?

    /// Creates a redacted diagnostics report, or nil when it could not be created.
    private let exportReport: () async -> Data?

    /// The current moment.
    private let now: () -> Date

    /// Reads again while the page is open.
    private var timer: Timer?

    /// Whether a read is running, so that a slow bridge never gets a second one on top.
    private var isReading = false

    /// Counts the times reading stopped, so that a read that outlived its page is dropped.
    private var generation = 0

    /// Starts without reading anything.
    init(
        read: @escaping () async -> BridgeDiagnostics?,
        export: @escaping () async -> Data?,
        now: @escaping () -> Date = Date.init
    ) {
        self.read = read
        exportReport = export
        self.now = now
    }

    /// The highest CPU use in the samples, or nil before the first sample.
    var peakCPU: Double? {
        samples.map(\.cpuPercent).max()
    }

    /// Reads now and every few seconds until `stop()`. A read scheduled before `stop()` never starts.
    func start() {
        guard timer == nil else { return }
        let started = generation
        Task { await refresh(started: started) }
        let timer = Timer(timeInterval: Self.interval, repeats: true) { [weak self] _ in
            Task { await self?.refresh(started: started) }
        }
        timer.tolerance = 1
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    /// Stops reading. The last report and samples stay for the next visit; a read still running is dropped.
    func stop() {
        timer?.invalidate()
        timer = nil
        generation += 1
        exportIssue = nil
    }

    /// Reads the report and adds a sample while the bridge runs. A failed read keeps the last report.
    ///
    /// Does nothing while another read runs, and drops a read that finishes after `stop()`.
    func refresh() async {
        await refresh(started: generation)
    }

    /// Reads unless reading stopped since `started`, the generation the read was scheduled in.
    private func refresh(started: Int) async {
        if isReading || started != generation { return }
        isReading = true
        defer { isReading = false }
        let report = await read()
        if started != generation { return }
        guard let report else {
            issue = "Could not read the bridge’s resources. It may be restarting."
            return
        }
        self.report = report
        issue = nil
        guard report.running else { return }
        let date = now()
        let sockets = (report.websockets?.clients ?? 0) + (report.websockets?.upstreams ?? 0)
        let processes = (report.claude?.running ?? 0) + (report.claude?.waiting ?? 0)
        samples.append(
            DiagnosticsSample(
                date: date,
                cpuPercent: report.cpu?.percent ?? 0,
                memoryBytes: report.memory?.rssBytes ?? 0,
                sockets: sockets,
                processes: processes
            )
        )
        samples.removeAll { $0.date < date.addingTimeInterval(-Self.window) }
    }

    /// Writes a redacted diagnostics report to the file the user chose.
    ///
    /// Does nothing while another export runs.
    /// - Returns: Whether the file was written. `exportIssue` explains a failure.
    func export(to file: URL) async -> Bool {
        if isExporting { return false }
        isExporting = true
        defer { isExporting = false }
        exportIssue = nil
        guard let data = await exportReport() else {
            exportIssue = "Could not create the diagnostics report. See Log."
            return false
        }
        do {
            try data.write(to: file, options: .atomic)
            return true
        } catch {
            exportIssue = "Could not save the diagnostics report: \(error.localizedDescription)"
            return false
        }
    }
}
