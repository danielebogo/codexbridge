import SwiftUI

/// One headline figure of the Usage page, with a line that puts it in context.
struct UsageTile: View {
    /// What the figure counts.
    let title: String

    /// The SF Symbol beside the title.
    let symbol: String

    /// The figure.
    let value: String

    /// A smaller figure after the main one, such as cache writes after cache reads.
    var secondary: String?

    /// The context below, such as the change since the previous period.
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: symbol)
                .font(.callout)
                .foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value).font(.title.weight(.semibold))
                if let secondary {
                    Text("· \(secondary)").font(.title3).foregroundStyle(.secondary)
                }
            }
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.7)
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
}
