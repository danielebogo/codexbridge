import SwiftUI

/// An account in Providers, with its state, its switch and a way into its details.
struct ProviderRow: View {
    /// The account to show.
    let connection: BridgeConnection

    /// Supplies its models and turns it on or off.
    @ObservedObject var bridge: BridgeController

    /// Knows whether it is signed in.
    @ObservedObject var monitor: BridgeMonitor

    /// Opens its sign-in.
    @ObservedObject var signIn: AccountSignIn

    /// Knows its latest API problem and its credit.
    @ObservedObject var alerts: ProviderAlerts

    /// Opens its details.
    let open: () -> Void

    /// Whether the sheet that replaces an API key is open.
    @State private var isReplacingKey = false

    var body: some View {
        HStack(spacing: 10) {
            Button(action: open) {
                HStack(spacing: 11) {
                    ProviderLogo(
                        provider: connection.provider,
                        size: 28
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 7) {
                            Text(connection.name)
                            MethodChip(method: connection.knownMethod)
                        }
                        Text(detail)
                            .font(.callout)
                            .foregroundStyle(needsAttention ? .orange : .secondary)
                        if isSignedOut, let issue = signIn.issue(of: connection.id) {
                            Text(issue).font(.callout).foregroundStyle(.orange)
                        }
                    }
                    Spacer()
                    if !isSignedOut { modelCount }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows its details")
            if isSignedOut && connection.usesApiKey {
                Button("Replace API Key…") { isReplacingKey = true }
            } else if isSignedOut {
                if signIn.waiting.contains(connection.id) { ProgressView().controlSize(.small) }
                Button("Sign In…") { signIn.start(connection.id) }
            }
            AccountSwitch(
                connection: connection,
                bridge: bridge
            )
            .controlSize(.small)
            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .sheet(isPresented: $isReplacingKey) {
            ReplaceApiKeySheet(
                connection: connection,
                bridge: bridge,
                monitor: monitor,
                alerts: alerts
            )
        }
    }

    /// What the last check found.
    private var state: AccountState? { monitor.accountStates[connection.id] }

    /// Whether the user has to sign in before the models work.
    private var isSignedOut: Bool { bridge.isEnabled(connection) && state == .signedOut }

    /// The latest API problem while the account is on, or nil once it answered again.
    private var problem: ProviderProblem.Kind? {
        bridge.isEnabled(connection) ? alerts.problems[connection.id] : nil
    }

    /// What is left on a prepaid account and under its key’s cap, or nil before the first read.
    private var credit: ProviderCredit? { alerts.credits[connection.id] }

    /// Whether the line under the name asks for the user's attention.
    private var needsAttention: Bool {
        isSignedOut || problem != nil || credit?.dollarsLeft.map { $0.amount < alerts.lowCreditThreshold } == true
    }

    /// The account's state, its API problem, or its summary with the credit and the key’s cap left, kept apart.
    private var detail: String {
        if let problem { return problem.label }
        let summary = AccountSummary.text(
            for: connection,
            state: state,
            pausedModels: visible,
            isKeyUnproved: monitor.isKeyUnproved(of: connection.id)
        )
        guard let credit else { return summary }
        var parts = [summary]
        let earlier = " at the last read"
        if let remaining = credit.remaining {
            parts.append("\(credit.formatted(remaining)) credit left\(credit.isBalanceFromAnEarlierRead ? earlier : "")")
        }
        if let keyRemaining = credit.keyRemaining, let keyLimit = credit.keyLimit {
            let cap = "key cap \(Self.dollars(keyRemaining)) of \(Self.dollars(keyLimit)) left"
            parts.append(cap + (credit.isCapFromAnEarlierRead ? earlier : ""))
        } else if credit.keyProblem != nil {
            parts.append(credit.keyLimit.map { "key cap \(Self.dollars($0)), amount left could not be read" } ?? "key cap could not be read")
        }
        return parts.joined(separator: " · ")
    }

    /// An amount in US dollars, the currency of an OpenRouter key's cap.
    private static func dollars(_ amount: Double) -> String {
        amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }

    /// How many of its models Codex shows.
    private var visible: Int { bridge.models(of: connection).filter(bridge.isVisible).count }

    /// The number of models in Codex.
    private var modelCount: some View {
        StatusChip(
            text: visible == 0 ? "No models" : "\(visible) model\(visible == 1 ? "" : "s")",
            tint: visible > 0 ? .green : .secondary
        )
    }
}
