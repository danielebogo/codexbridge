import ServiceManagement

/// Registers the app to open at login.
protocol LoginItemService {
    /// What macOS recorded, which the user can change in System Settings.
    var status: SMAppService.Status { get }

    /// Adds the app to Login Items.
    func register() throws

    /// Removes the app from Login Items.
    func unregister() throws
}

/// The system's Login Items, which the app uses outside tests.
extension SMAppService: LoginItemService {}
