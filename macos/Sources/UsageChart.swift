import Charts
import SwiftUI

/// Tokens per day, stacked by kind, so a day's total and its cache share show at a glance.
struct UsageChart: View {
    /// One stacked segment of a bar.
    private struct Segment: Identifiable {
        /// The day of the bar.
        let date: Date

        /// The kind of tokens, as shown in the legend.
        let kind: String

        /// How many tokens of that kind.
        let tokens: Int

        /// The day and kind, which are unique together.
        var id: String { "\(date.timeIntervalSince1970)-\(kind)" }
    }

    /// The kinds in stacking order, with their colors.
    private static let kinds: KeyValuePairs<String, Color> = ["Input": .blue, "Output": .purple, "Cache read": .teal, "Cache write": .orange]

    /// Every day of the period, including days without turns.
    let days: [UsageSummary.Day]

    /// The whole period, which the chart covers even when its first or last days have no turns.
    let interval: DateInterval

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Tokens per day").font(.headline)
            Chart(segments) { segment in
                BarMark(
                    x: .value("Day", segment.date, unit: .day),
                    y: .value("Tokens", segment.tokens)
                )
                .foregroundStyle(by: .value("Kind", segment.kind))
            }
            .chartXScale(domain: interval.start...interval.end)
            .chartForegroundStyleScale(domain: Self.kinds.map(\.key), range: Self.kinds.map(\.value))
            .chartLegend(position: .top, alignment: .trailing)
            .chartYAxis {
                AxisMarks { value in
                    AxisGridLine()
                    AxisValueLabel {
                        if let tokens = value.as(Int.self) { Text(tokens.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_US")))) }
                    }
                }
            }
            .frame(height: 200)
        }
        .padding(14)
        .modifier(CardBackground())
    }

    /// Each day split into its kinds. Empty kinds are left out so they draw nothing.
    private var segments: [Segment] {
        days.flatMap { day in
            [("Input", day.input), ("Output", day.output), ("Cache read", day.cacheRead), ("Cache write", day.cacheWrite)]
                .filter { $0.1 > 0 }
                .map {
                    Segment(
                        date: day.date,
                        kind: $0.0,
                        tokens: $0.1
                    )
                }
        }
    }
}
