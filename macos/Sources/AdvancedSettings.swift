import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// The bridge's resources, queues, CLI processes and limits, with the log and a diagnostics report.
///
/// Resources are read every few seconds only while this page is open.
struct AdvancedSettings: View {
    /// Supplies the service details and opens the log.
    @ObservedObject var bridge: BridgeController

    /// Reads the resources and saves reports.
    @ObservedObject var diagnostics: DiagnosticsMonitor

    /// Whether a report is being created.
    @State private var isExporting = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ForEach([diagnostics.issue, diagnostics.exportIssue].compactMap { $0 }, id: \.self) { issue in
                    Label(issue, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                if diagnostics.report?.running == false {
                    Label("The bridge isn’t running. Start it to see its resources.", systemImage: "pause.circle")
                        .foregroundStyle(.secondary)
                }
                tiles
                section("Queues") {
                    HStack(alignment: .top, spacing: 12) {
                        QueueCard(
                            title: "Bridge → Codex",
                            symbol: "arrow.uturn.backward",
                            queue: report?.websockets?.toClient
                        )
                        QueueCard(
                            title: "Bridge → Providers",
                            symbol: "arrow.right",
                            queue: report?.websockets?.toUpstream
                        )
                    }
                }
                section("Active CLI processes") { processes }
                HStack(alignment: .top, spacing: 12) {
                    section("Limits") { limits }
                    section("Diagnostics") { diagnosticsCard }
                }
            }
            .padding(20)
        }
        .onAppear { diagnostics.start() }
        .onDisappear { diagnostics.stop() }
    }

    /// The last report, or nil before the first one.
    private var report: BridgeDiagnostics? { diagnostics.report }

    /// CPU, memory, WebSockets and CLI processes, each with its sparkline.
    private var tiles: some View {
        let samples = diagnostics.samples
        let processes = report?.claude
        return HStack(spacing: 12) {
            DiagnosticsTile(
                title: "CPU",
                symbol: "cpu",
                value: report?.cpu.map { String(format: "%.1f%%", $0.percent) } ?? "—",
                history: samples.map(\.cpuPercent),
                tint: .blue,
                detail: diagnostics.peakCPU.map { String(format: "Peak %.1f%% · last 5 min", $0) } ?? "Last 5 minutes"
            )
            DiagnosticsTile(
                title: "Memory",
                symbol: "memorychip",
                value: report?.memory.map { QueueCard.bytes($0.rssBytes) } ?? "—",
                history: samples.map { Double($0.memoryBytes) },
                tint: .purple,
                detail: report?.limits?.maxBufferedBytes.map { "Buffer budget \(QueueCard.bytes($0))" } ?? "Resident memory"
            )
            DiagnosticsTile(
                title: "WebSocket",
                symbol: "antenna.radiowaves.left.and.right",
                value: report?.websockets.map { "\($0.clients + $0.upstreams) open" } ?? "—",
                history: samples.map { Double($0.sockets) },
                tint: .teal,
                detail: report?.websockets.map { "\($0.clients) from Codex · \($0.upstreams) to providers" } ?? "Codex and providers"
            )
            DiagnosticsTile(
                title: "CLI processes",
                symbol: "terminal",
                value: processes.map { String($0.running) } ?? "—",
                secondary: processes.map { "+ \($0.waiting) waiting" },
                history: samples.map { Double($0.processes) },
                tint: .orange,
                detail: report?.limits?.maxNativeProcesses.map { "At most \($0) at once" } ?? "Running and waiting"
            )
        }
    }

    /// Each CLI process with its state, age and resources.
    private var processes: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let turns = report?.turns, !turns.isEmpty {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 10) {
                    GridRow {
                        Text("Model")
                        Text("PID")
                        Text("State")
                        Text("Running").gridColumnAlignment(.trailing)
                        Text("CPU").gridColumnAlignment(.trailing)
                        Text("Memory").gridColumnAlignment(.trailing)
                    }
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    Divider().gridCellUnsizedAxes(.horizontal)
                    ForEach(turns) { ProcessRow(turn: $0) }
                }
            } else {
                Text("No CLI process is running.").foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .modifier(CardBackground())
    }

    /// The limits in force, which only `config.json` changes.
    private var limits: some View {
        let limits = report?.limits
        return VStack(alignment: .leading, spacing: 8) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                limit("Concurrent requests", limits?.maxConcurrentRequests.map(String.init))
                limit("CLI processes", limits?.maxNativeProcesses.map(String.init))
                limit("Buffer budget", limits?.maxBufferedBytes.map(QueueCard.bytes))
                limit("WebSockets", limits.map { $0.maxWebSockets.map(String.init) ?? "No limit" })
                limit("Request body timeout", limits?.bodyTimeoutMs.map(Self.limitDuration))
                limit("Tool result wait", limits?.toolWaitTimeoutMs.map(Self.limitDuration))
                limit("API reply silence", limits?.apiIdleTimeoutMs.map(Self.limitDuration))
            }
            .font(.callout)
            Text("Change them under “limits” in config.json, then restart the bridge.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .modifier(CardBackground())
    }

    /// The service's identity, the log and the report.
    private var diagnosticsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                SettingsRowLabel(
                    title: "Diagnostics report",
                    detail: "Resources, settings and the last 500 log lines. Keys, addresses and your name are removed."
                )
                Spacer()
                if isExporting { ProgressView().controlSize(.small) }
                Button("Export…", action: export).disabled(isExporting)
            }
            Divider()
            HStack {
                SettingsRowLabel(
                    title: "Bridge log",
                    detail: "Errors and the results of the actions you run here."
                )
                Spacer()
                Button("Show in Finder") { bridge.revealLog() }
                Button("View Log") { bridge.openLog() }
            }
            Divider()
            Text(service)
                .font(.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .modifier(CardBackground())
    }

    /// The process, revision and uptime of the running service.
    private var service: String {
        let snapshot = bridge.snapshot
        return [
            snapshot?.pid.map { "PID \($0)" },
            snapshot?.revision.map { "Revision \($0.prefix(8))" },
            snapshot?.uptimeSeconds.map { "Up \(Uptime.text($0))" },
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }

    /// A titled group of the page.
    private func section<Content: View>(
        _ title: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// One limit, or a dash before the first report.
    private func limit(
        _ name: String,
        _ value: String?
    ) -> some View {
        GridRow {
            Text(name).frame(maxWidth: .infinity, alignment: .leading)
            Text(value ?? "—").monospacedDigit().foregroundStyle(.secondary).gridColumnAlignment(.trailing)
        }
    }

    /// Asks where to save the report, writes it, then shows it in Finder.
    private func export() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = "Codex Bridge diagnostics \(Date().formatted(.iso8601.year().month().day())).json"
        guard panel.runModal() == .OK, let file = panel.url else { return }
        isExporting = true
        Task {
            if await diagnostics.export(to: file) { NSWorkspace.shared.activateFileViewerSelecting([file]) }
            isExporting = false
        }
    }

    /// Milliseconds in the largest whole unit, such as `30 s`, `5 min` or `24 h`.
    static func limitDuration(_ milliseconds: Int) -> String {
        if milliseconds >= 3_600_000, milliseconds % 3_600_000 == 0 { return "\(milliseconds / 3_600_000) h" }
        if milliseconds >= 60_000, milliseconds % 60_000 == 0 { return "\(milliseconds / 60_000) min" }
        return "\(milliseconds / 1000) s"
    }
}
