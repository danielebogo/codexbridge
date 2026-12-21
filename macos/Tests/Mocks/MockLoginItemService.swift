import ServiceManagement

/// Records login item changes without touching the Mac's own Login Items.
final class MockLoginItemService: LoginItemService {
    /// What macOS reports.
    var status = SMAppService.Status.notRegistered

    /// What macOS reports after a successful registration.
    var statusAfterRegistering = SMAppService.Status.enabled

    /// Why changes fail, or nil when they succeed.
    var stubbedError: Error?

    func register() throws {
        if let stubbedError { throw stubbedError }
        status = statusAfterRegistering
    }

    func unregister() throws {
        if let stubbedError { throw stubbedError }
        status = .notRegistered
    }
}
