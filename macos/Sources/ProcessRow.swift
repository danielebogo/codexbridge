import SwiftUI

/// One CLI process in the Advanced page, without anything from the conversation.
struct ProcessRow: View {
    /// The process.
    let turn: BridgeDiagnostics.Turn

    var body: some View {
        GridRow {
            Text(turn.model ?? "—")
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(turn.pid.map(String.init) ?? "—").monospacedDigit().foregroundStyle(.secondary)
            state
            Text(Self.age(turn.ageSeconds)).monospacedDigit().gridColumnAlignment(.trailing)
            Text(turn.cpuPercent.map { String(format: "%.1f%%", $0) } ?? "—").monospacedDigit().gridColumnAlignment(.trailing)
            Text(turn.rssBytes.map(QueueCard.bytes) ?? "—").monospacedDigit().gridColumnAlignment(.trailing)
        }
        .font(.callout)
    }

    /// Running, or waiting for Codex with how long.
    @ViewBuilder private var state: some View {
        if turn.isWaiting {
            Label(
                "Waiting for Codex\(turn.waitingSeconds.map { " · \(Self.age($0))" } ?? "")",
                systemImage: "hourglass"
            )
            .foregroundStyle(.secondary)
        } else {
            Text(turn.state.capitalized)
        }
    }

    /// Seconds as minutes and seconds, or hours past an hour.
    static func age(_ seconds: Int) -> String {
        let duration = Duration.seconds(seconds)
        return seconds < 3600
            ? duration.formatted(.time(pattern: .minuteSecond))
            : duration.formatted(.time(pattern: .hourMinute))
    }
}
