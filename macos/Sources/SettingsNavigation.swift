import Combine

/// What the Settings window shows, which other parts of the app can choose before opening it.
@MainActor
final class SettingsNavigation: ObservableObject {
    /// The visible section.
    ///
    /// Leaving Providers also leaves the account that was open there.
    @Published var section = SettingsSection.general {
        didSet { if section != .providers { connection = nil } }
    }

    /// The account whose details are open in Providers, or nil for the list.
    @Published var connection: BridgeConnection.ID?

    /// Whether the steps that add a provider are open.
    @Published var isAddingProvider = false

    /// The models to list. Kept while another section is visible.
    @Published var modelFilter = ModelFilter()

    /// Shows only the models waiting for a decision.
    func showNewModels() {
        modelFilter = ModelFilter(scope: .new)
        section = .models
    }

    /// Shows the list of accounts.
    func showProviders() {
        section = .providers
        connection = nil
    }

    /// Shows the details of one connection.
    func showConnection(_ id: BridgeConnection.ID) {
        section = .providers
        connection = id
    }

    /// Shows every model of one connection.
    func showModels(ofAccount account: String) {
        modelFilter = ModelFilter(
            scope: .all,
            account: account
        )
        section = .models
    }
}
