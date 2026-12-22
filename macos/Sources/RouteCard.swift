import SwiftUI

/// What one route to a model offers, with its switch and its name in the picker.
struct RouteCard: View {
    /// The route to describe.
    let route: BridgeModel

    /// Shows, hides and renames the route.
    @ObservedObject var bridge: BridgeController

    var body: some View {
        let connection = bridge.connections.first { $0.id == route.identity.account }
        let account = bridge.accountName(of: route.identity)
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                ProviderLogo(
                    provider: route.provider,
                    size: 28
                )
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(account).fontWeight(.semibold)
                        MethodChip(method: connection?.knownMethod)
                    }
                    Text(route.model).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                Toggle(
                    "Show \(account) in Codex",
                    isOn: Binding {
                        bridge.isVisible(route)
                    } set: { isOn in
                        bridge.setVisibility(
                            isOn,
                            of: route
                        )
                    }
                )
                .toggleStyle(.switch)
                .labelsHidden()
                .disabled(!bridge.canChangeVisibility(of: route))
            }
            .padding(12)
            row("Name in Codex") {
                ModelNameField(
                    model: route,
                    bridge: bridge
                )
                .frame(width: 170)
            }
            row("Context") { fact(route.contextSummary ?? "Not reported") }
            row("Reasoning") { fact(support(route.reasoning, yes: "Adjustable")) }
            row("Image input") { fact(support(route.images, yes: "Supported")) }
            if let pricing = route.pricing {
                row("Price per 1M tokens") { fact(pricing.detail) }
            }
            if let billing = connection?.billingName {
                row("Billing") { StatusChip(text: billing) }
            }
            // Free routes pay for themselves with the prompts they may keep, which the user should weigh.
            if connection?.billing == "free" || route.pricing?.isFree == true {
                row("Data") { StatusChip(text: "May log prompts", tint: .orange) }
            }
        }
        .modifier(CardBackground())
    }

    /// A labelled fact below a divider.
    private func row(
        _ title: String,
        @ViewBuilder content: () -> some View
    ) -> some View {
        VStack(spacing: 0) {
            Divider()
            HStack {
                Text(title).foregroundStyle(.secondary)
                Spacer()
                content()
            }
            .frame(minHeight: 34)
        }
        .padding(.leading, 12)
        .padding(.trailing, 12)
        .accessibilityElement(children: .contain)
    }

    /// Plain text on the right of a row.
    private func fact(_ text: String) -> some View {
        Text(text).monospacedDigit()
    }

    /// Describes a capability an older service may not report.
    private func support(
        _ isSupported: Bool?,
        yes: String
    ) -> String {
        guard let isSupported else { return "Not reported" }
        return isSupported ? yes : "Not supported"
    }
}
