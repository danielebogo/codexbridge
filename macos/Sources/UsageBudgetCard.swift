import SwiftUI

/// The monthly budget of metered and credit routes: the limit, this month's spending and what happens at 100%.
struct UsageBudgetCard: View {
    /// Holds the budget and this month's spending.
    @ObservedObject var usage: UsageMonitor

    var body: some View {
        let spent = usage.monthSpent
        let limit = usage.budget.monthlyLimit
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(dollars(spent)).font(.title3.weight(.semibold)).monospacedDigit()
                Text("of").foregroundStyle(.secondary)
                TextField("Monthly limit", value: monthlyLimit, format: .currency(code: "USD"), prompt: Text("No limit"))
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 100)
                    .accessibilityLabel("Monthly limit in dollars")
                Spacer()
                Text("resets \(resetDate)").font(.callout).foregroundStyle(.secondary)
            }
            if let limit = UsageBudget.limit(from: limit) {
                ProgressView(value: min(spent / limit, 1))
                    .tint(spent >= limit ? .red : spent >= limit * 0.8 ? .orange : .accentColor)
                    .accessibilityValue(Self.shareDescription(spent: spent, limit: limit))
                Text("You are notified at \(UsageBudget.thresholds.map { "\($0)%" }.formatted(.list(type: .and))). Estimated costs are checked every ten minutes while Codex Bridge is open.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Picker("At 100%", selection: $usage.budget.pausesPaidAccounts) {
                    Text("Notify only").tag(false)
                    Text("Turn off paid accounts").tag(true)
                }
                .fixedSize()
            } else {
                Text("Set a limit to be notified at 50%, 80% and 100% of it. Subscription and free routes never count.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .modifier(CardBackground())
    }

    /// The limit, where an empty field or less than a cent means no budget.
    private var monthlyLimit: Binding<Double?> {
        Binding(
            get: { usage.budget.monthlyLimit },
            set: { usage.budget.monthlyLimit = UsageBudget.limit(from: $0) }
        )
    }

    /// The first day of next month, when spending starts again from zero.
    private var resetDate: String {
        let start = usage.calendar.dateInterval(of: .month, for: Date())?.end ?? Date()
        return start.formatted(.dateTime.day().month(.abbreviated))
    }

    /// What VoiceOver says about the share of the limit spent. Formatted rather than converted to an integer, which
    /// would stop the app for a share too large to hold.
    static func shareDescription(
        spent: Double,
        limit: Double
    ) -> String {
        "\((spent / limit).formatted(.percent.precision(.fractionLength(0)))) of the monthly limit"
    }

    /// An amount in US dollars, as the providers bill it.
    private func dollars(_ amount: Double) -> String {
        amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }
}
