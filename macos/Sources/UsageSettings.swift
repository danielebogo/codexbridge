import SwiftUI

/// Tokens, estimated costs and the monthly budget, by period, provider, account and model.
///
/// Missing data is named rather than hidden: requests without usage, paid requests without a price, and failures.
struct UsageSettings: View {
    /// Reads the record and keeps the budget.
    @ObservedObject private var usage: UsageMonitor

    /// Supplies account names.
    @ObservedObject private var bridge: BridgeController

    /// The days added up.
    @State private var period = UsagePeriod.thirtyDays

    /// The routes added up.
    @State private var filter = UsageFilter.all

    /// Observes the services it presents.
    init(services: AppServices) {
        usage = services.usage
        bridge = services.bridge
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                controls
                if let issue = usage.issue {
                    Label(issue, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                if let summary = usage.summary(period: period, filter: filter) {
                    content(summary)
                } else if usage.issue == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .padding(20)
        }
        .task { await usage.refresh() }
    }

    /// The period and the filter.
    private var controls: some View {
        HStack {
            Picker("Period", selection: $period) {
                ForEach(UsagePeriod.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            Spacer()
            Picker("Show", selection: $filter) {
                Text("All providers").tag(UsageFilter.all)
                let options = filterOptions
                if !options.providers.isEmpty {
                    Section("Providers") {
                        ForEach(options.providers, id: \.self) { Text(bridge.providerName($0)).tag(UsageFilter.provider($0)) }
                    }
                }
                if !options.accounts.isEmpty {
                    Section("Accounts") {
                        ForEach(options.accounts, id: \.self) { Text(bridge.accountName($0)).tag(UsageFilter.account($0)) }
                    }
                }
                if !options.models.isEmpty {
                    Section("Models") {
                        ForEach(options.models, id: \.slug) { Text($0.name).tag(UsageFilter.model($0.slug)) }
                    }
                }
            }
            .labelsHidden()
            .fixedSize()
        }
    }

    /// The figures, the chart and the breakdowns of a summary.
    @ViewBuilder private func content(_ summary: UsageSummary) -> some View {
        let totals = summary.totals
        HStack(spacing: 12) {
            UsageTile(
                title: "Input tokens",
                symbol: "arrow.up",
                value: tokens(totals.input),
                detail: change(summary, \.input)
            )
            UsageTile(
                title: "Output tokens",
                symbol: "arrow.down",
                value: tokens(totals.output),
                detail: change(summary, \.output)
            )
            UsageTile(
                title: "Cache read · write",
                symbol: "arrow.triangle.2.circlepath",
                value: tokens(totals.cacheRead),
                secondary: tokens(totals.cacheWrite),
                detail: totals.cacheHitRate.map { "Cache hit rate \($0.formatted(.percent.precision(.fractionLength(0))))" } ?? "No cached prompts"
            )
            UsageTile(
                title: "Estimated API cost",
                symbol: "dollarsign.circle",
                value: dollars(totals.cost),
                detail: totals.unpriced > 0 ? "Excludes \(totals.unpriced) unpriced \(requests(totals.unpriced))" : "CLI subscriptions excluded"
            )
        }
        missingData(totals)
        UsageChart(
            days: summary.days,
            interval: summary.interval
        )
        HStack(alignment: .top, spacing: 16) {
            accounts(summary.accounts)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            VStack(alignment: .leading, spacing: 16) {
                models(summary.models)
                VStack(alignment: .leading, spacing: 8) {
                    heading(
                        "Monthly budget",
                        detail: "Metered and credit routes"
                    )
                    UsageBudgetCard(usage: usage)
                }
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }

    /// What the figures leave out, so a low number is not mistaken for little use.
    @ViewBuilder private func missingData(_ totals: UsageSummary.Totals) -> some View {
        let notes = [
            totals.unpriced > 0 ? "\(totals.unpriced) paid \(requests(totals.unpriced)) had no price, so the estimate leaves \(totals.unpriced == 1 ? "it" : "them") out." : nil,
            totals.withoutUsage > 0 ? "\(totals.withoutUsage) \(requests(totals.withoutUsage)) finished without usage data from the provider." : nil,
            totals.failed > 0 ? "\(totals.failed) \(requests(totals.failed)) failed or \(totals.failed == 1 ? "was" : "were") cancelled." : nil,
        ].compactMap { $0 }
        if !notes.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(notes, id: \.self) { Label($0, systemImage: "info.circle") }
            }
            .font(.callout)
            .foregroundStyle(.secondary)
        }
    }

    /// Tokens and cost by account.
    private func accounts(_ accounts: [UsageSummary.Account]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            heading("By account", detail: nil)
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 0) {
                GridRow {
                    Text("Account")
                    Text("Billing")
                    Text("Tokens").gridColumnAlignment(.trailing)
                    Text("Est. cost").gridColumnAlignment(.trailing)
                }
                .font(.callout.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.vertical, 8)
                ForEach(accounts) { account in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        HStack(spacing: 8) {
                            ProviderLogo(
                                provider: account.provider,
                                size: 20
                            )
                            Text(bridge.accountName(account.connection)).lineLimit(1)
                        }
                        StatusChip(text: BridgeConnection.name(ofBilling: account.billing) ?? account.billing)
                        Text(tokens(account.tokens)).monospacedDigit()
                        Text(cost(of: account)).monospacedDigit().foregroundStyle(account.billing == "subscription" ? .secondary : .primary)
                    }
                    .padding(.vertical, 8)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 4)
            .modifier(CardBackground())
            if accounts.isEmpty {
                Text("No requests in this period.").foregroundStyle(.secondary)
            }
        }
    }

    /// The routes with the most tokens.
    private func models(_ models: [UsageSummary.Model]) -> some View {
        let most = max(models.first?.tokens ?? 0, 1)
        return VStack(alignment: .leading, spacing: 8) {
            heading("By model", detail: models.isEmpty ? nil : "Top \(models.count) by tokens")
            VStack(spacing: 12) {
                ForEach(models) { model in
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text("\(model.name) · \(bridge.accountName(model.connection))").lineLimit(1)
                            Spacer()
                            Text(["subscription", "free"].contains(model.billing) ? tokens(model.tokens) : "\(tokens(model.tokens)) · \(dollars(model.cost))\(model.unpriced > 0 ? " + ?" : "")")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        ProgressView(value: Double(model.tokens), total: Double(most))
                    }
                    .accessibilityElement(children: .combine)
                }
                if models.isEmpty {
                    Text("No requests in this period.").foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(14)
            .modifier(CardBackground())
        }
    }

    /// A section title with a note on the right.
    private func heading(
        _ title: String,
        detail: String?
    ) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).font(.headline)
            Spacer()
            if let detail { Text(detail).font(.callout).foregroundStyle(.secondary) }
        }
    }

    /// The providers, accounts and routes in the whole record, for the filter.
    private var filterOptions: (providers: [String], accounts: [String], models: [(slug: String, name: String)]) {
        let entries = usage.record?.entries(calendar: usage.calendar) ?? []
        let providers = Set(entries.map(\.route.provider)).sorted()
        let accounts = Set(entries.map(\.route.connection)).sorted()
        var names: [String: String] = [:]
        for entry in entries.sorted(by: { $0.day < $1.day }) { names[entry.slug] = entry.route.name }
        let models = names.map { (slug: $0.key, name: $0.value) }.sorted { $0.name < $1.name }
        return (providers, accounts, models)
    }

    /// The change since the previous period, in words.
    private func change(
        _ summary: UsageSummary,
        _ count: KeyPath<UsageSummary.Totals, Int>
    ) -> String {
        guard let change = summary.change(count) else { return "Nothing to compare with" }
        let arrow = change >= 0 ? "▲" : "▼"
        return "\(arrow) \(abs(change).formatted(.percent.precision(.fractionLength(0)))) vs \(period.comparison)"
    }

    /// What an account cost, or why it has no cost.
    private func cost(of account: UsageSummary.Account) -> String {
        switch account.billing {
        case "subscription": return "Included"
        case "free": return dollars(0)
        default: return account.unpriced > 0 ? "\(dollars(account.cost)) + ?" : dollars(account.cost)
        }
    }

    /// "request" or "requests".
    private func requests(_ count: Int) -> String {
        count == 1 ? "request" : "requests"
    }

    /// A token count such as 48.2M.
    private func tokens(_ count: Int) -> String {
        count.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(Locale(identifier: "en_US")))
    }

    /// An amount in US dollars, as the providers bill it.
    private func dollars(_ amount: Double) -> String {
        amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }
}
