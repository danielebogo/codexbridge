import SwiftUI

/// The messages waiting in one direction across the bridge's WebSockets.
struct QueueCard: View {
    /// The direction, such as `Bridge → Codex`.
    let title: String

    /// The SF Symbol beside the title.
    let symbol: String

    /// The queue, or nil before the first report.
    let queue: BridgeDiagnostics.Queue?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol).font(.headline)
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                row("Queued", queue.map { Self.bytes($0.bufferedBytes) })
                row("Congestion", congestion, tint: isCongested ? .orange : .green)
                row("Episodes", queue?.episodes.map { "\($0) since start" })
                row("Longest", queue?.longestMs.map { $0 == 0 ? "—" : Self.duration(milliseconds: $0) })
            }
            .font(.callout)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .modifier(CardBackground())
        .accessibilityElement(children: .combine)
    }

    /// Whether a socket in this direction holds 8 MiB or more right now.
    private var isCongested: Bool { (queue?.activeCount ?? 0) > 0 }

    /// Whether messages pile up right now.
    private var congestion: String? {
        guard let queue else { return nil }
        guard let active = queue.activeCount, active > 0 else { return "None" }
        return "\(active) socket\(active == 1 ? "" : "s") above 8 MB"
    }

    /// One labelled figure, or a dash while it is unknown, in `tint` when it signals a state.
    private func row(
        _ label: String,
        _ value: String?,
        tint: Color = .primary
    ) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary)
            Text(value ?? "—").monospacedDigit().foregroundStyle(value == nil ? .primary : tint)
        }
    }

    /// A size in the units Activity Monitor uses.
    static func bytes(_ count: Int) -> String {
        Int64(count).formatted(
            .byteCount(
                style: .memory,
                spellsOutZero: false
            )
            .locale(Locale(identifier: "en_US"))
        )
    }

    /// Milliseconds as seconds with one decimal, or minutes and seconds past a minute.
    static func duration(milliseconds: Int) -> String {
        if milliseconds < 60_000 { return String(format: "%.1f s", Double(milliseconds) / 1000) }
        return Duration.milliseconds(milliseconds).formatted(.time(pattern: .minuteSecond))
    }
}
