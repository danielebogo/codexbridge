/// Where a clicked notification takes the user.
///
/// Raw values are stored in delivered notifications, so they stay the same across versions.
enum BridgeDestination: String {
    /// The menu bar panel, with the service status and controls.
    case panel = "Bridge"

    /// The new models in Settings.
    case newModels = "Models"

    /// The update in the General section of Settings.
    case updates = "General"

    /// The accounts in Settings.
    case providers = "Providers"

    /// Usage and the budget in Settings.
    case usage = "Usage"
}
