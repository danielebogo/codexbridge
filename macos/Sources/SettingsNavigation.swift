import Combine

/// What the Settings window shows, which other parts of the app can choose before opening it.
@MainActor
final class SettingsNavigation: ObservableObject {
    /// The visible section.
    @Published var section = SettingsSection.general

    /// The models to list. Kept while another section is visible.
    @Published var modelFilter = ModelFilter()

    /// Shows only the models waiting for a decision.
    func showNewModels() {
        modelFilter = ModelFilter(scope: .new)
        section = .models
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
