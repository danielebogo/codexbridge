import SwiftUI
import UserNotifications

/// The macOS permission and which events are worth a notification.
struct NotificationSettings: View {
    /// Holds the permission and the choices.
    @ObservedObject var notifications: BridgeNotifications

    var body: some View {
        Form {
            Section { permission }
            Section("Models") {
                Toggle(isOn: $notifications.notifiesNewModels) {
                    SettingsRowLabel(
                        title: "New models discovered",
                        detail: "When a provider you use adds a model. Nothing is added to Codex without you."
                    )
                }
            }
            Section("Bridge") {
                Toggle(isOn: $notifications.notifiesOutages) {
                    SettingsRowLabel(
                        title: "Bridge not responding",
                        detail: "After two failed checks in a row, about two minutes. Never sent after you stop it yourself."
                    )
                }
            }
        }
        .formStyle(.grouped)
        .toggleStyle(.switch)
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
