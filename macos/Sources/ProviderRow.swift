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
                    }
                    Spacer()
                    if !isSignedOut { modelCount }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows its details")
            if isSignedOut {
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
    }

    /// What the last check found.
    private var state: AccountState? { monitor.accountStates[connection.id] }

    /// Whether the user has to sign in before the models work.
    private var isSignedOut: Bool { bridge.isEnabled(connection) && state == .signedOut }

    /// The latest API problem while the account is on, or nil once it answered again.
    private var problem: ProviderProblem.Kind? {
        bridge.isEnabled(connection) ? alerts.problems[connection.id] : nil
    }

    /// The dollars left on a prepaid account, or nil when unknown.
    private var remaining: Double? { alerts.credits[connection.id]?.remaining }

    /// Whether the line under the name asks for the user's attention.
    private var needsAttention: Bool {
        isSignedOut || problem != nil || remaining.map { $0 < alerts.lowCreditThreshold } == true
    }

    /// The account's state, its API problem, or its summary with the credit left.
    private var detail: String {
        if let problem { return problem.label }
        let summary = AccountSummary.text(
            for: connection,
            state: state,
            pausedModels: visible
        )
        guard let remaining else { return summary }
        let amount = remaining.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
        return "\(summary) · \(amount) credit left"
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
