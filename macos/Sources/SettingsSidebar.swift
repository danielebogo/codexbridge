import SwiftUI

/// Identifies the app and lists the sections of the Settings window.
struct SettingsSidebar: View {
    /// Supplies the status and the number of models.
    @ObservedObject private var bridge: BridgeController

    /// Supplies the new models.
    @ObservedObject private var monitor: BridgeMonitor

    /// Holds the visible section.
    @ObservedObject private var navigation: SettingsNavigation

    /// The services behind the observed objects.
    private let services: AppServices

    /// Observes the services it presents.
    init(services: AppServices) {
        self.services = services
        bridge = services.bridge
        monitor = services.monitor
        navigation = services.navigation
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            identity
            Divider().padding(.horizontal, 14)
            List(selection: selection) {
                ForEach(SettingsSection.allCases) { row($0) }
            }
            .listStyle(.sidebar)
        }
    }

    /// The app, its state and its version.
    private var identity: some View {
        HStack(spacing: 10) {
            AppIconImage(size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text("Codex Bridge").fontWeight(.semibold)
                HStack(spacing: 5) {
                    ServiceStatusDot(kind: bridge.status.kind)
                    Text("\(bridge.status.label) · \(bridge.version)")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, 6)
        .padding(.bottom, 12)
        .accessibilityElement(children: .combine)
    }

    /// A list can clear its selection, but some section is always visible.
    private var selection: Binding<SettingsSection?> {
        Binding(
            get: { navigation.section },
            set: { if let section = $0 { navigation.section = section } }
        )
    }

    /// A section with its icon and badge.
    private func row(_ section: SettingsSection) -> some View {
        Label {
            Text(section.rawValue)
        } icon: {
            Image(systemName: section.symbol)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 21, height: 21)
                .background(section.tint, in: RoundedRectangle(cornerRadius: 5.5, style: .continuous))
        }
        .badge(badge(section))
        .tag(section)
        .padding(.vertical, 2)
    }

    /// Warns about accounts that need a sign-in. New models take precedence over the number in the picker.
    private func badge(_ section: SettingsSection) -> Text? {
        if section == .providers {
            if services.signedOutAccounts.isEmpty { return nil }
            return Text(Image(systemName: "exclamationmark.circle.fill"))
                .foregroundColor(.orange)
                .accessibilityLabel("Sign-in needed")
        }
        if section != .models { return nil }
        let new = services.newModels.count
        if new > 0 { return Text("\(new) new") }
        let visible = bridge.visibleModelCount
        return visible > 0 ? Text("\(visible)") : nil
    }
}
