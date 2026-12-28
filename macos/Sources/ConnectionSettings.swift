import SwiftUI

/// The details of one account: its login, its models and its removal.
struct ConnectionSettings: View {
    /// Models listed before the rest are only counted.
    private static let listedModels = 4

    /// The account to show.
    let connection: BridgeConnection

    /// Supplies its models and changes it.
    @ObservedObject private var bridge: BridgeController

    /// Knows whether it is signed in.
    @ObservedObject private var monitor: BridgeMonitor

    /// Opens its sign-in.
    @ObservedObject private var signIn: AccountSignIn

    /// The services behind the observed objects.
    private let services: AppServices

    /// The command-line tool it uses, once found.
    @State private var tool: ProviderTool?

    /// Whether the user asked for a check that is still running.
    @State private var isChecking = false

    /// How many checks had answered when the last requested one could not run, or nil when it ran. A later answer
    /// makes the message out of date.
    @State private var answersBeforeSkippedCheck: Int?

    /// Whether the removal is waiting for confirmation.
    @State private var isConfirmingRemoval = false

    /// Whether the sheet that replaces an API key is open.
    @State private var isReplacingKey = false

    /// Whether the sheet that changes the account's own model names is open.
    @State private var isEditingModelNames = false

    /// Observes the services it presents.
    init(
        connection: BridgeConnection,
        services: AppServices
    ) {
        self.connection = connection
        self.services = services
        bridge = services.bridge
        monitor = services.monitor
        signIn = services.signIn
    }

    var body: some View {
        Form {
            Section { identity }
            Section("Connection") {
                LabeledContent("Method") {
                    HStack(spacing: 7) {
                        MethodChip(method: connection.knownMethod)
                        Text(connection.methodName)
                    }
                }
                if connection.usesApiKey {
                    LabeledContent("API key") {
                        HStack(spacing: 10) {
                            Text(AccountSummary.login(of: connection))
                            Button("Replace…") { isReplacingKey = true }
                                .disabled(bridge.installation != .bundled || bridge.operation != nil)
                        }
                    }
                } else {
                    LabeledContent("Login", value: AccountSummary.login(of: connection))
                }
                if let names = connection.modelNames {
                    LabeledContent("Model names") {
                        HStack(spacing: 10) {
                            Text(names.joined(separator: ", ")).lineLimit(1).truncationMode(.tail)
                            Button("Edit…") { isEditingModelNames = true }
                                .disabled(bridge.installation != .bundled || bridge.operation != nil)
                        }
                    }
                }
                if let location = tool?.location {
                    LabeledContent("Tool") {
                        Text(location).font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                    }
                }
                check
            }
            Section { models } header: {
                HStack {
                    Text("Models")
                    Spacer()
                    Text(modelCount).font(.callout).fontWeight(.regular).foregroundStyle(.secondary)
                }
            }
            Section {
                Button(role: .destructive) { isConfirmingRemoval = true } label: {
                    Label("Remove Provider…", systemImage: "trash").foregroundStyle(.red)
                }
                .disabled(bridge.installation != .bundled || bridge.operation != nil)
            }
        }
        .formStyle(.grouped)
        .task {
            tool = await bridge.readTools()?.first { $0.provider == connection.provider }
        }
        .sheet(isPresented: $isReplacingKey) {
            ReplaceApiKeySheet(
                connection: connection,
                bridge: bridge,
                monitor: monitor,
                alerts: services.alerts
            )
        }
        .sheet(isPresented: $isEditingModelNames) {
            EditModelNamesSheet(
                connection: connection,
                bridge: bridge,
                monitor: monitor
            )
        }
        .alert("Remove \(connection.name)?", isPresented: $isConfirmingRemoval) {
            Button("Remove Provider", role: .destructive) {
                Task { _ = await services.remove(connection) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(removalConsequence)
        }
    }

    /// The account, its state and its switch.
    private var identity: some View {
        HStack(spacing: 12) {
            ProviderLogo(
                provider: connection.provider,
                size: 40
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(connection.name).font(.headline)
                Text(AccountSummary.text(
                    for: connection,
                    state: state,
                    pausedModels: visible.count,
                    isKeyUnproved: monitor.isKeyUnproved(of: connection.id)
                ))
                .font(.callout)
                .foregroundStyle(connection.isEnabled && state == .signedOut ? .orange : .secondary)
            }
            .accessibilityElement(children: .combine)
            Spacer()
            Text(bridge.isEnabled(connection) ? "Enabled" : "Off").font(.callout).foregroundStyle(.secondary).accessibilityHidden(true)
            AccountSwitch(
                connection: connection,
                bridge: bridge
            )
        }
        .padding(.vertical, 4)
    }

    /// Checks the sign-in now, or opens it.
    private var check: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Button(isChecking ? "Checking…" : "Check Connection") {
                    isChecking = true
                    Task {
                        let answers = monitor.answerCount(of: connection.id)
                        let state = await monitor.checkAccount(connection.id)
                        answersBeforeSkippedCheck = state == nil ? answers : nil
                        isChecking = false
                    }
                }
                .disabled(isChecking || monitor.isDiscovering || bridge.operation != nil)
                if state == .signedOut && !connection.usesApiKey {
                    Button("Sign In…") { signIn.start(connection.id) }
                }
                Spacer()
                if isChecking || signIn.waiting.contains(connection.id) { ProgressView().controlSize(.small) }
                result
            }
            if state != .signedIn, let issue = signIn.issue(of: connection.id) { Text(issue).font(.callout).foregroundStyle(.orange) }
        }
    }

    /// What the last check found.
    @ViewBuilder private var result: some View {
        if signIn.waiting.contains(connection.id) {
            Text("Waiting for sign-in…").foregroundStyle(.secondary)
        } else if !isChecking {
            if answersBeforeSkippedCheck == monitor.answerCount(of: connection.id) {
                Text("The bridge was busy. Try again.").foregroundStyle(.secondary)
            } else {
                switch state {
                case .signedIn where monitor.isKeyUnproved(of: connection.id):
                    Label("Key not verified", systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                        .help("The models are listed, but the key could not be checked. A wrong key would show only at your next message.")
                case .signedIn: Label("Connected", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                case .signedOut: Label(connection.usesApiKey ? AccountSummary.text(for: connection, state: state, pausedModels: 0, isKeyUnproved: false) : "Not signed in", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                case .notInstalled: Label("Tool not found", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
                case .failed: Label("No answer. Check your connection and try again.", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                case nil: EmptyView()
                }
            }
        }
    }

    /// The first models in Codex and a way to the rest.
    @ViewBuilder private var models: some View {
        let shown = visible
        ForEach(shown.prefix(Self.listedModels)) { model in
            LabeledContent(model.name) {
                Text(model.model).font(.system(size: 11, design: .monospaced))
            }
        }
        LabeledContent {
            Button("Manage in Models") { services.navigation.showModels(ofAccount: connection.id) }
        } label: {
            if shown.isEmpty {
                Text("No models in Codex").foregroundStyle(.secondary)
            } else if shown.count > Self.listedModels {
                Text("and \(shown.count - Self.listedModels) more").foregroundStyle(.secondary)
            }
        }
    }

    /// What the last check found.
    private var state: AccountState? { monitor.accountStates[connection.id] }

    /// Its models in Codex.
    private var visible: [BridgeModel] { bridge.models(of: connection).filter(bridge.isVisible) }

    /// How many of the known models Codex shows.
    private var modelCount: String {
        let configured = Set(bridge.models(of: connection).map(\.model))
        let offered = monitor.catalogs.first { $0.account == connection.id }?.models.map(\.model) ?? []
        return "\(visible.count) of \(configured.union(offered).count) enabled"
    }

    /// What removing the account changes, and what it leaves alone.
    private var removalConsequence: String {
        let count = visible.count
        let models = count == 0 ? "" : "\(count) model\(count == 1 ? " disappears" : "s disappear") from Codex the next time it loads models. "
        let kept = connection.usesApiKey ? "Its API key is deleted." : "You stay signed in to the command-line tool."
        return "\(models)Existing chats with this provider stop working. \(kept)"
    }
}
