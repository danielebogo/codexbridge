import ServiceManagement
import Testing

// Failure modes:
// - A switch that shows the request instead of what macOS recorded
// - A registration waiting for approval shown as turned off
// - A change made in System Settings while the window is open
@MainActor
struct LoginItemTests {
    /// Stands in for macOS.
    private let service = MockLoginItemService()

    @Test func test_setEnabled_acceptedChange_followsMacOS() {
        let item = LoginItem(service: service)
        #expect(!item.isEnabled)

        item.setEnabled(true)
        #expect(item.isEnabled)
        item.setEnabled(false)

        #expect(!item.isEnabled)
        #expect(item.issue == nil)
    }

    @Test func test_setEnabled_approvalNeeded_staysOnAndReportsIt() {
        service.statusAfterRegistering = .requiresApproval
        let item = LoginItem(service: service)

        item.setEnabled(true)

        #expect(item.isEnabled)
        #expect(item.status == .requiresApproval)
    }

    @Test func test_setEnabled_refusedChange_keepsTheRealStateAndExplains() {
        service.stubbedError = CancellationError()
        let item = LoginItem(service: service)

        item.setEnabled(true)

        #expect(!item.isEnabled)
        #expect(item.issue != nil)
    }

    @Test func test_refresh_changeInSystemSettings_isShown() {
        let item = LoginItem(service: service)
        service.status = .enabled

        item.refresh()

        #expect(item.isEnabled)
    }
}
