import AppKit
import SwiftUI

/// Connects a provider through its command-line tool, with the login the tool has or a separate one.
struct AddProviderToolStep: View {
    /// Where the supported tools explain their installation.
    private static let installationGuide = URL(string: "https://github.com/danielebogo/codexbridge#provider-discovery-and-optional-configuration")!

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
            AddProviderFormRow(label: "Runs through", hint: "Your credentials stay with the tool. Codex Bridge never reads or stores them.") {
                runner
            }
            if let tool = flow.tool, tool.path != nil {
                GridRow {
                    Color.clear.frame(width: 0, height: 0)
                    connection(tool).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            AddProviderFormRow(label: "Billing", hint: listing.note) {
                Text(listing.billingSummary(at: ""))
            }
            if flow.canAddSeparateLogin, flow.account == listing.id {
                GridRow {
                    Color.clear.frame(width: 0, height: 0)
                    Button("Add another \(listing.name) login…", action: flow.startSeparateLogin)
                        .buttonStyle(.link)
                        .disabled(flow.isBusy)
                }
            }
        }
    }

    /// The tool, or how to get it.
    @ViewBuilder private var runner: some View {
        if let tool = flow.tool {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 11) {
                    ProviderLogo(
                        provider: tool.provider,
                        size: 28
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tool.name)
                        if let location = tool.location {
                            Text(location)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Spacer()
                    chip(tool)
                }
                .padding(.horizontal, 14)
                .frame(height: 52)
                .modifier(CardBackground())
                HStack(spacing: 4) {
                    if tool.path == nil { Link("Install it", destination: Self.installationGuide) }
                    Text(tool.path == nil ? "or" : "Installed elsewhere?").foregroundStyle(.secondary)
                    Button("choose a binary…", action: chooseBinary).buttonStyle(.link).disabled(flow.isBusy)
                }
                .font(.callout)
            }
        } else if flow.tools == nil {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Looking for its command-line tool…").foregroundStyle(.secondary)
            }
        } else {
            Button("Look Again") { Task { await flow.loadTools() } }
        }
    }

    /// The state of a tool's default login.
    @ViewBuilder private func chip(_ tool: ProviderTool) -> some View {
        if tool.path == nil {
            StatusChip(text: "Not installed")
        } else if flow.isAdded(tool.provider) {
            StatusChip(text: "Added")
        } else {
            switch monitor.accountStates[tool.provider] {
            case .signedIn: StatusChip(text: "Signed in", tint: .green)
            case .signedOut: StatusChip(text: "Not signed in", tint: .orange)
            default: EmptyView()
            }
        }
    }

    /// What is left to do before the chosen account can be used.
    @ViewBuilder private func connection(_ tool: ProviderTool) -> some View {
        if let account = flow.account {
            if flow.isConnected {
                Label("Signed in. Continue to choose the models.", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            } else if monitor.accountStates[account] == .signedOut || signIn.waiting.contains(account) {
                card(
                    "Sign in to \(flow.accountName.isEmpty || account == tool.provider ? tool.name : flow.accountName)",
                    detail: "\(tool.name)’s own sign-in opens in Terminal and your browser. Your credentials stay with the CLI. Codex Bridge never reads or stores them."
                ) {
                    Button { flow.openSignIn() } label: { Label("Open Sign-In in Terminal", systemImage: "terminal") }
                        .buttonStyle(.borderedProminent)
                    if signIn.waiting.contains(account) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for sign-in…").foregroundStyle(.secondary)
                    }
                }
                if let issue = signIn.issue { Text(issue).foregroundStyle(.orange) }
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

    /// Asks for a tool installed in an unusual place.
    private func chooseBinary() {
        let panel = NSOpenPanel()
        panel.message = "Choose the claude, grok or agy command."
        panel.prompt = "Choose"
        panel.showsHiddenFiles = true
        panel.canChooseDirectories = false
        // The command's name tells which tool it is, and a link can have another one.
        panel.resolvesAliases = false
        if panel.runModal() == .OK, let file = panel.url { Task { await flow.locateTool(at: file) } }
    }
}
