import SwiftUI

/// Guides the user from a connection method to the first models.
struct AddProviderSheet: View {
    /// Holds the answers and runs the actions.
    @StateObject private var flow: AddProviderFlow

    /// Knows whether the account is signed in.
    @ObservedObject private var monitor: BridgeMonitor

    /// Opens the account once it is connected.
    private let navigation: SettingsNavigation

    /// Opens the CLI's sign-in.
    private let signIn: AccountSignIn

    /// Supplies the accounts in use.
    private let bridge: BridgeController

    /// Starts the steps from the beginning.
    init(services: AppServices) {
        _flow = StateObject(wrappedValue: AddProviderFlow(services: services))
        monitor = services.monitor
        navigation = services.navigation
        signIn = services.signIn
        bridge = services.bridge
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            ScrollView {
                step.frame(maxWidth: .infinity, alignment: .topLeading)
            }
            if let issue = flow.issue {
                Label(issue, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            footer
        }
        .padding(20)
        .frame(width: 580, height: 500)
        .task { await flow.loadTools() }
        .interactiveDismissDisabled(flow.isBusy)
    }

    /// The title and the position in the steps.
    private var header: some View {
        HStack {
            Text(title).font(.title3.weight(.semibold))
            Spacer()
            HStack(spacing: 6) {
                ForEach(AddProviderFlow.Step.allCases, id: \.self) { step in
                    if step != .method { Image(systemName: "chevron.right").font(.system(size: 8)).foregroundStyle(.tertiary) }
                    Text("\(step.rawValue) \(step.title)")
                        .fontWeight(step == flow.step ? .semibold : .regular)
                        .foregroundStyle(step == flow.step ? Color.accentColor : .secondary)
                }
            }
            .font(.callout)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Step \(flow.step.rawValue) of \(AddProviderFlow.Step.allCases.count): \(flow.step.title)")
        }
    }

    /// What the visible step does.
    private var title: String {
        switch flow.step {
        case .method: return "Add Provider"
        case .connect:
            switch flow.method {
            case .cli: return "Add Command-Line Tool"
            case .nim: return "Connect NVIDIA NIM"
            case .custom: return "Connect Custom Provider"
            case .openRouter: return "Connect OpenRouter"
            }
        case .models: return "Choose Models"
        }
    }

    /// The visible step.
    @ViewBuilder private var step: some View {
        switch flow.step {
        case .method: AddProviderMethodStep(flow: flow)
        case .connect:
            if flow.method == .cli {
                AddProviderToolStep(
                    flow: flow,
                    monitor: monitor,
                    signIn: signIn
                )
            } else {
                AddProviderApiStep(
                    flow: flow,
                    monitor: monitor
                )
            }
        case .models: AddProviderModelStep(flow: flow)
        }
    }

    /// Moves between the steps.
    private var footer: some View {
        HStack {
            if let previous = AddProviderFlow.Step(rawValue: flow.step.rawValue - 1) {
                Button("Back") { flow.step = previous }.disabled(flow.isBusy)
            }
            if flow.isBusy { ProgressView().controlSize(.small) }
            Spacer()
            Button("Cancel", role: .cancel) {
                Task {
                    // The sheet stays open, with the reason, when the account added here could not be removed.
                    if await flow.cancel() { navigation.isAddingProvider = false }
                }
            }
            .keyboardShortcut(.cancelAction)
            .disabled(flow.isBusy)
            switch flow.step {
            case .method:
                Button("Continue") { flow.step = .connect }.keyboardShortcut(.defaultAction)
            case .connect:
                Button("Continue") { flow.step = .models }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!flow.isConnected || flow.isBusy)
            case .models:
                Button(flow.chosenModels.count == 1 ? "Add 1 Model" : "Add \(flow.chosenModels.count) Models") {
                    Task {
                        guard let account = await flow.addModels() else { return }
                        navigation.isAddingProvider = false
                        navigation.showConnection(account)
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(flow.chosenModels.isEmpty || flow.isBusy)
            }
        }
        .controlSize(.large)
    }
}
