import SwiftUI

/// Service status, startup, updates and the local port.
struct GeneralSettings: View {
    /// Supplies the service state and runs its actions.
    @ObservedObject private var bridge: BridgeController

    /// Checks for updates.
    @ObservedObject private var updates: BridgeUpdates

    /// Opens the app at login.
    @ObservedObject private var loginItem: LoginItem

    /// Whether Stop is waiting for confirmation.
    @State private var isConfirmingStop = false

    /// Observes the services it presents.
    init(services: AppServices) {
        bridge = services.bridge
        updates = services.updates
        loginItem = services.loginItem
    }

    var body: some View {
        Form {
            Section("Status") { status }
            Section("Startup") { startup }
            Section("Updates") {
                Toggle(isOn: $updates.checksAutomatically) {
                    SettingsRowLabel(
                        title: "Check for updates automatically",
                        detail: lastCheck
                    )
                }
                UpdateStatusRow(updates: updates)
            }
            if let port = bridge.snapshot?.port, bridge.installation != .missing {
                Section("Connection") {
                    LabeledContent {
                        Text(String(port)).monospacedDigit().textSelection(.enabled)
                    } label: {
                        SettingsRowLabel(
                            title: "Port",
                            detail: "Codex connects to the bridge on this local port."
                        )
                    }
                }
            }
        }
        .formStyle(.grouped)
        .toggleStyle(.switch)
        .alert("Stop Codex Bridge?", isPresented: $isConfirmingStop) {
            Button("Stop Bridge", role: .destructive) { Task { await bridge.stop() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(ServiceStatus.stopConsequence)\n\n\(ServiceStatus.stopDuration)")
        }
    }

    /// The state of the service and the actions that apply to it.
    private var status: some View {
        let status = bridge.status
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Image(systemName: status.kind == .running ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(tint(status.kind))
                    .frame(width: 36, height: 36)
                    .background(tint(status.kind).opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(status.kind == .running ? "Bridge is running" : status.label).fontWeight(.semibold)
                    if let summary {
                        Text(summary).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                Spacer()
                if bridge.change != nil { ProgressView().controlSize(.small) }
                ForEach(status.actions, id: \.self) { action in
                    Button {
                        if action == .stop {
                            isConfirmingStop = true
                        } else {
                            Task { await bridge.perform(action) }
                        }
                    } label: {
                        Label(action.title, systemImage: action.symbol).labelStyle(.titleAndIcon)
                    }
                    .disabled(action.needsApplicationsFolder && !bridge.inApplications)
                }
                .disabled(bridge.operation != nil)
            }
            if let caption = status.caption {
                Text(caption).font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }

    /// The change in progress, or the facts of a running service.
    private var summary: String? {
        if let change = bridge.change { return "\(change)…" }
        guard bridge.status.kind == .running, let snapshot = bridge.snapshot else { return nil }
        let models = bridge.visibleModelCount
        return [
            snapshot.port.map { "localhost:\($0)" },
            snapshot.uptimeSeconds.map { "up \(Uptime.text($0))" },
            "\(models) model\(models == 1 ? "" : "s") in Codex",
        ].compactMap { $0 }.joined(separator: " · ")
    }

    /// Opens the app at login, once macOS agrees.
    @ViewBuilder private var startup: some View {
        Toggle(isOn: Binding(
            get: { loginItem.isEnabled },
            set: { loginItem.setEnabled($0) }
        )) {
            SettingsRowLabel(
                title: "Open Codex Bridge at login",
                detail: "Shows the menu bar icon after you sign in. The bridge itself starts at login unless you stopped it."
            )
        }
        if loginItem.status == .requiresApproval {
            LabeledContent {
                Button("Open System Settings…") { loginItem.openSystemSettings() }
            } label: {
                Text("macOS needs your approval in Login Items.").foregroundStyle(.orange)
            }
        }
        if let issue = loginItem.issue {
            Text(issue).foregroundStyle(.orange)
        }
    }

    /// When the latest release was last read.
    private var lastCheck: String {
        let occasion = "When the app opens and when you open its panel"
        guard let date = updates.lastChecked else { return occasion }
        return "\(occasion) · last checked \(date.formatted(date: .abbreviated, time: .shortened))"
    }

    /// The color of a state.
    private func tint(_ kind: ServiceStatus.Kind) -> Color {
        switch kind {
        case .running: return .green
        case .notResponding: return .red
        case .notRunning, .unavailable, .setupRequired: return .orange
        case .checking, .stopped: return .gray
        }
    }
}
