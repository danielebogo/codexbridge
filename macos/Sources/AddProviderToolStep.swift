import SwiftUI

/// Connects a provider through its command-line tool, with the login the tool has or a separate one.
struct AddProviderToolStep: View {
    /// The provider to connect.
    let listing: ProviderListing

    /// Holds the chosen account.
    @ObservedObject var flow: AddProviderFlow

    /// Knows whether accounts are signed in.
    @ObservedObject var monitor: BridgeMonitor

    /// Opens the sign-in.
    @ObservedObject var signIn: AccountSignIn

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 14) {
            AddProviderKeyChoice(
                listing: listing,
                flow: flow
            )
            if let warning = listing.warning {
                GridRow {
                    ProviderWarning(
                        title: "\(listing.name) can act without asking",
                        detail: warning
                    )
                    .gridCellColumns(2)
                }
            }
            AddProviderFormRow(label: "Runs through", hint: "Your credentials stay with the tool. Codex Bridge never reads or stores them.") {
                AddProviderToolCard(
                    flow: flow,
                    monitor: monitor
                )
            }
            if let host = listing.host {
                AddProviderHostRow(
                    host: host,
                    flow: flow
                )
            }
            if let tool = flow.tool, tool.path != nil, flow.hostRefusal == nil {
                GridRow {
                    Color.clear.frame(width: 0, height: 0)
                    connection(tool).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            AddProviderFormRow(label: "Billing", hint: listing.note) {
                Text(listing.billingSummary(at: ""))
            }
            if flow.canAddSeparateLogin, flow.account == listing.id, !flow.isLoginForAnotherHost, flow.hostRefusal == nil {
                GridRow {
                    Color.clear.frame(width: 0, height: 0)
                    Button("Add another \(listing.name) login…", action: flow.startSeparateLogin)
                        .buttonStyle(.link)
                        .disabled(flow.isBusy)
                }
            }
        }
    }

    /// What is left to do before the chosen account can be used.
    @ViewBuilder private func connection(_ tool: ProviderTool) -> some View {
        if let account = flow.account {
            if flow.isConnected {
                Label("Signed in. Continue to choose the models.", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            } else if flow.isLoginForAnotherHost {
                card(
                    "Add a login for this host",
                    detail: "\(tool.name) signs in to one host per login, and this one may belong to another. To use it, put the host back as it was. To use the host above, add a login of its own."
                ) {
                    Button("Add a Separate Login…", action: flow.startSeparateLogin)
                        .disabled(flow.isBusy)
                }
            } else if monitor.accountStates[account] == .signedOut || signIn.waiting.contains(account) || signIn.issue(of: account) != nil {
                card(
                    "Sign in to \(flow.accountName.isEmpty || account == tool.provider ? tool.name : flow.accountName)",
                    detail: listing.signInExplanation
                ) {
                    Button { flow.openSignIn() } label: { Label("Open Sign-In in Terminal", systemImage: "terminal") }
                        .buttonStyle(.borderedProminent)
                    if signIn.waiting.contains(account) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for sign-in…").foregroundStyle(.secondary)
                    }
                }
                if let issue = signIn.issue(of: account) { Text(issue).foregroundStyle(.orange) }
            } else if monitor.isDiscovering {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Checking the sign-in…").foregroundStyle(.secondary)
                }
            } else {
                HStack(spacing: 10) {
                    Text("Could not check the sign-in.").foregroundStyle(.orange)
                    Button("Try Again") { Task { await flow.checkAccount() } }
                }
            }
        } else if !tool.multipleAccounts {
            Text("Its account is already in Codex Bridge, and \(tool.name) keeps only one login.").foregroundStyle(.secondary)
        } else {
            card(
                "Add another \(tool.name) account",
                detail: "It gets its own login, sessions and models, apart from the account you already use. The name appears after its models."
            ) {
                TextField("Account name", text: $flow.accountName, prompt: Text("Work"))
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 180)
                    .disabled(flow.isBusy)
                    .onSubmit { Task { await flow.createAccount() } }
                Button("Create and Sign In") { Task { await flow.createAccount() } }
                    .disabled(flow.isBusy || flow.accountName.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
    }

    /// An explanation with the controls that follow from it.
    private func card(
        _ title: String,
        detail: String,
        @ViewBuilder actions: () -> some View
    ) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "person.crop.circle")
                .font(.system(size: 16))
                .foregroundStyle(Color.accentColor)
                .frame(width: 32, height: 32)
                .background(Color.accentColor.opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 10) {
                SettingsRowLabel(
                    title: title,
                    detail: detail
                )
                HStack(spacing: 10) { actions() }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .modifier(CardBackground())
    }
}
