import SwiftUI

/// The content of the visible section, with the last failure above it.
struct SettingsDetail: View {
    /// Supplies the outcome of actions in every section.
    @ObservedObject private var bridge: BridgeController

    /// Holds the visible section.
    @ObservedObject private var navigation: SettingsNavigation

    /// The services the sections present.
    private let services: AppServices

    /// Observes the services it presents.
    init(services: AppServices) {
        self.services = services
        bridge = services.bridge
        navigation = services.navigation
    }

    var body: some View {
        VStack(spacing: 0) {
            if let issue = bridge.issue {
                HStack {
                    Label(issue, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Spacer()
                    Button("View Log") { bridge.openLog() }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                Divider()
            }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        // Owned here, above the sections, so that a notification opening another section keeps the sheet and the
        // account it may have created.
        .sheet(isPresented: $navigation.isAddingProvider) { AddProviderSheet(services: services) }
    }

    /// The visible section.
    @ViewBuilder private var content: some View {
        switch navigation.section {
        case .general: GeneralSettings(services: services)
        case .providers: ProvidersSettings(services: services)
        case .models: ModelsSettings(services: services)
        case .usage: UsageSettings(services: services)
        case .notifications:
            NotificationSettings(
                notifications: services.notifications,
                alerts: services.alerts
            )
        case .privacy: PrivacySettings(services: services)
        case .advanced:
            AdvancedSettings(
                bridge: services.bridge,
                diagnostics: services.diagnostics
            )
        case .about: AboutSettings(services: services)
        }
    }
}
