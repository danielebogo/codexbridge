/// Something worth a macOS notification, which the user can turn off.
///
/// Raw values store the choices, so they stay the same across versions.
enum NotificationEvent: String, CaseIterable {
    /// A provider catalog gained models.
    case newModels = "notifiesNewModels"

    /// A newer version of the app was published.
    case update = "notifiesUpdates"

    /// The bridge is not running, although the user did not stop it.
    case stopped = "notifiesStops"

    /// The bridge runs without answering.
    case unresponsive = "notifiesOutages"

    /// Codex is not set up to use the running bridge.
    case disconnected = "notifiesDisconnections"

    /// An account with models in Codex is signed out.
    case signIn = "notifiesSignIns"

    /// Paid routes reached a share of the monthly budget.
    case budget = "notifiesBudget"

    /// An API account refused its key, ran out of credit or stopped answering.
    case providerProblem = "notifiesProviderProblems"

    /// A prepaid account’s balance fell below the chosen amount.
    case lowCredit = "notifiesLowCredit"

    /// Lets a newer notification replace an older one about the same subject.
    var identifier: String {
        switch self {
        case .newModels: return "new-models"
        case .update: return "update"
        case .stopped, .unresponsive: return "bridge-outage"
        case .disconnected: return "bridge-disconnected"
        case .signIn: return "sign-in"
        case .budget: return "budget"
        case .providerProblem: return "provider-problem"
        case .lowCredit: return "low-credit"
        }
    }
}
