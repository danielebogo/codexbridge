import SwiftUI
import UserNotifications

/// The macOS permission and which events are worth a notification.
struct NotificationSettings: View {
    /// Holds the permission and the choices.
    @ObservedObject var notifications: BridgeNotifications

    /// Holds the low-credit amount.
    @ObservedObject var alerts: ProviderAlerts

    var body: some View {
        Form {
            Section { permission }
            Section("Models") {
                toggle(
                    .newModels,
                    title: "New models discovered",
                    detail: "When a provider you use adds a model. Nothing is added to Codex without you."
                )
            }
            Section("Bridge") {
                toggle(
                    .update,
                    title: "Update available",
                    detail: "Shown once per version."
                )
                toggle(
                    .stopped,
                    title: "Bridge stopped unexpectedly",
                    detail: "When it hasn’t restarted on its own within about two minutes. Never sent after you stop it yourself."
                )
                toggle(
                    .unresponsive,
                    title: "Bridge not responding",
                    detail: "When it runs but fails two checks in a row, about two minutes."
                )
                toggle(
                    .disconnected,
                    title: "Disconnected from Codex",
                    detail: "When Codex’s configuration no longer points to the bridge."
                )
            }
            Section("Accounts and billing") {
                toggle(
                    .signIn,
                    title: "Sign-in needed",
                    detail: "When an account with models in Codex is signed out. Checked every six hours."
                )
                toggle(
                    .providerProblem,
                    title: "API account problems",
                    detail: "When a provider refuses the API key, runs out of credit or stops answering a request."
                )
                Toggle(isOn: $notifications[.lowCredit]) {
                    HStack {
                        SettingsRowLabel(
                            title: "Low credit",
                            detail: "When a dollar balance or an OpenRouter key’s spending cap falls below this amount. Checked every ten minutes."
                        )
                        Spacer()
                        TextField(
                            "Amount",
                            value: $alerts.lowCreditThreshold,
                            format: .currency(code: "USD").locale(Locale(identifier: "en_US"))
                        )
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .multilineTextAlignment(.trailing)
                        .frame(width: 80)
                        .accessibilityLabel("Low credit amount")
                    }
                }
                toggle(
                    .budget,
                    title: "Budget thresholds",
                    detail: "At 50%, 80% and 100% of the monthly budget set in Usage. Checked every ten minutes."
                )
            }
        }
        .formStyle(.grouped)
        .toggleStyle(.switch)
    }

    /// The choice for one event.
    private func toggle(
        _ event: NotificationEvent,
        title: String,
        detail: String
    ) -> some View {
        Toggle(isOn: $notifications[event]) {
            SettingsRowLabel(
                title: title,
                detail: detail
            )
        }
    }

    /// What macOS allows and how to change it.
    private var permission: some View {
        LabeledContent {
            switch notifications.permission {
            case .notDetermined: Button("Turn On") { Task { await notifications.requestPermission() } }
            case nil: ProgressView().controlSize(.small)
            default: Button("Open System Settings…") { notifications.openSettings() }
            }
        } label: {
            SettingsRowLabel(
                title: title,
                detail: detail
            )
        }
    }

    /// The permission in a few words.
    private var title: String {
        switch notifications.permission {
        case .authorized, .provisional: return "Notifications are allowed"
        case .denied: return "Notifications are off"
        case .notDetermined: return "Notifications are not set up"
        default: return "Checking permission…"
        }
    }

    /// What the permission means for the choices below.
    private var detail: String {
        switch notifications.permission {
        case .denied: return "Allow them in System Settings to receive the notifications below."
        case .notDetermined: return "macOS asks for your permission the first time."
        default: return "Sounds and banners are set in System Settings."
        }
    }
}
