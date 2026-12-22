import SwiftUI

/// The sections of the Settings window, in sidebar order.
enum SettingsSection: String, CaseIterable, Identifiable {
    /// Service status, startup and updates.
    case general = "General"

    /// Connected accounts.
    case providers = "Providers"

    /// Models and their names in Codex.
    case models = "Models"

    /// Tokens, costs and the monthly budget.
    case usage = "Usage"

    /// What macOS notifications to receive.
    case notifications = "Notifications"

    /// Folder permissions and where prompts go.
    case privacy = "Privacy"

    /// Technical details and logs.
    case advanced = "Advanced"

    /// Version, project and licenses.
    case about = "About"

    /// The section itself, which is unique.
    var id: Self { self }

    /// The SF Symbol beside the name.
    var symbol: String {
        switch self {
        case .general: return "gearshape"
        case .providers: return "puzzlepiece.extension"
        case .models: return "square.stack.3d.up"
        case .usage: return "chart.bar.xaxis"
        case .notifications: return "bell.badge"
        case .privacy: return "hand.raised"
        case .advanced: return "slider.horizontal.3"
        case .about: return "info.circle"
        }
    }

    /// The color behind the symbol.
    var tint: Color {
        switch self {
        case .general, .about: return .gray
        case .providers, .privacy: return .blue
        case .models: return .purple
        case .usage: return .green
        case .notifications: return .red
        case .advanced: return Color(nsColor: .darkGray)
        }
    }
}
