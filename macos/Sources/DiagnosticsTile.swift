import Charts
import SwiftUI

/// One resource of the Advanced page: its current figure, a sparkline of the last minutes and some context.
struct DiagnosticsTile: View {
    /// What the figure measures.
    let title: String

    /// The SF Symbol beside the title.
    let symbol: String

    /// The current figure.
    let value: String

    /// A smaller figure after the main one, such as waiting processes after running ones.
    var secondary: String?

    /// The figure over the last minutes, oldest first.
    let history: [Double]

    /// The sparkline's color.
    let tint: Color

    /// The context below, such as the peak or the limit.
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: symbol)
                .font(.callout)
                .foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value).font(.title.weight(.semibold))
                if let secondary {
                    Text(secondary).font(.title3).foregroundStyle(.secondary)
                }
            }
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            sparkline
            Text(detail)
                .font(.callout)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .modifier(CardBackground())
        .accessibilityElement(children: .combine)
    }

    /// The range the line spans, from the lowest to the highest sample, so small changes stay visible.
    private var scale: ClosedRange<Double> {
        let low = history.min() ?? 0
        let high = history.max() ?? 0
        let margin = max((high - low) * 0.1, 0.001)
        return (low - margin)...(high + margin)
    }

    /// The history as a line without axes, hidden until there are two samples.
    private var sparkline: some View {
        Chart(Array(history.enumerated()), id: \.offset) { sample in
            LineMark(
                x: .value("Sample", sample.offset),
                y: .value(title, sample.element)
            )
            .interpolationMethod(.monotone)
            .foregroundStyle(tint)
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartYScale(domain: scale)
        .frame(height: 26)
        .opacity(history.count < 2 ? 0 : 1)
        .accessibilityHidden(true)
    }
}
