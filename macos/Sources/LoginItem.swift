import Combine
import ServiceManagement

/// Whether the app opens at login.
@MainActor
final class LoginItem: ObservableObject {
    /// What macOS recorded.
    @Published private(set) var status: SMAppService.Status

    /// Why the last change failed.
    @Published private(set) var issue: String?

    /// Records the choice in macOS.
    private let service: LoginItemService

    /// Manages this app's own login item unless tests supply another service.
    init(service: LoginItemService = SMAppService.mainApp) {
        self.service = service
        status = service.status
    }

    /// Whether the user asked for the app to open at login, even if macOS still needs an approval.
    var isEnabled: Bool { status == .enabled || status == .requiresApproval }

    /// Reads a choice the user may have changed in System Settings.
    func refresh() {
        status = service.status
    }

    /// Adds or removes the login item, then shows what macOS actually recorded.
    func setEnabled(_ isEnabled: Bool) {
        issue = nil
        do {
            if isEnabled {
                try service.register()
            } else {
                try service.unregister()
            }
        } catch {
            issue = "Could not change the login item. \(error.localizedDescription)"
        }
        refresh()
    }

    /// Opens Login Items, where macOS asks for the approval.
    func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}
