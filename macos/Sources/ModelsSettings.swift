import SwiftUI

/// The models of every connection, with a switch and a picker name for each.
struct ModelsSettings: View {
    /// Supplies the configured models and changes them.
    @ObservedObject private var bridge: BridgeController

    /// Supplies the models that could be added.
    @ObservedObject private var monitor: BridgeMonitor

    /// Holds the filter.
    @ObservedObject private var navigation: SettingsNavigation

    /// Whether the last refresh got no answer from any provider.
    @State private var refreshFailed = false

    /// The model whose routes are being compared.
    @State private var comparedModel: String?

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
        let entries = entries
        let shown = navigation.modelFilter.apply(
            to: entries,
            isEnabled: isEnabled,
            accountName: { bridge.accountName(of: $0.identity) }
        )
        let duplicates = duplicates(in: entries)
        VStack(alignment: .leading, spacing: 12) {
            filters(entries)
            if navigation.modelFilter.scope == .new && !services.newModels.isEmpty { newModelsBanner }
            if refreshFailed {
                Text(refreshFailure)
                    .foregroundStyle(.orange)
            }
            if shown.isEmpty {
                empty
            } else {
                table(shown, duplicates: duplicates)
                legend(showsDuplicates: shown.contains { duplicates.contains($0.id) })
            }
        }
        .padding(20)
        .frame(maxHeight: .infinity, alignment: .top)
        .sheet(item: compared) { comparison in
            RouteComparisonSheet(
                comparison: comparison,
                bridge: bridge
            )
        }
    }

    /// The open comparison, kept in step with the bridge. It closes when only one route is left.
    private var compared: Binding<RouteComparison?> {
        Binding {
            comparedModel.flatMap { comparison(of: $0) }
        } set: {
            comparedModel = $0?.id
        }
    }

    /// The routes to a model, or nil when there is nothing to compare.
    private func comparison(of model: String) -> RouteComparison? {
        RouteComparison(
            model: model,
            in: bridge.snapshot?.models ?? []
        )
    }

    /// Everything that is configured or could be added.
    private var entries: [ModelListEntry] {
        ModelListEntry.entries(
            routes: bridge.snapshot?.models ?? [],
            offered: services.offeredModels,
            new: services.newModels
        )
    }

    /// Whether the picker shows an entry, counting a choice that is still being applied.
    private func isEnabled(_ entry: ModelListEntry) -> Bool {
        entry.route.map(bridge.isVisible) ?? false
    }

    /// Enabled entries whose model Codex can also reach another way.
    private func duplicates(in entries: [ModelListEntry]) -> Set<ModelListEntry.ID> {
        let enabled = Dictionary(grouping: entries.filter(isEnabled), by: \.identity.model)
        return Set(enabled.values.filter { $0.count > 1 }.joined().map(\.id))
    }

    /// The scope, the filters and the refresh button.
    private func filters(_ entries: [ModelListEntry]) -> some View {
        HStack(spacing: 8) {
            Picker("Show", selection: $navigation.modelFilter.scope) {
                Text("All \(entries.count)").tag(ModelFilter.Scope.all)
                Text("Enabled \(entries.filter(isEnabled).count)").tag(ModelFilter.Scope.enabled)
                Text("New \(entries.filter(\.isNew).count)").tag(ModelFilter.Scope.new)
            }
            .pickerStyle(.segmented)
            .fixedSize()
            Picker("Provider", selection: $navigation.modelFilter.account) {
                Text("All providers").tag(String?.none)
                Divider()
                ForEach(accounts(in: entries), id: \.self) { account in
                    Text(accountNames[account] ?? account).tag(String?.some(account))
                }
            }
            .fixedSize()
            Picker("Capability", selection: $navigation.modelFilter.capability) {
                Text("Any capability").tag(ModelCapability?.none)
                Divider()
                ForEach(ModelCapability.allCases) { Text($0.rawValue).tag(ModelCapability?.some($0)) }
            }
            .fixedSize()
            Spacer()
            if monitor.isDiscovering { ProgressView().controlSize(.small) }
            Button {
                let account = navigation.modelFilter.account
                Task {
                    let answered = await monitor.discoverNow(account: account)
                    // The message names the filtered account, so it only applies while the filter is unchanged.
                    if navigation.modelFilter.account == account { refreshFailed = !answered }
                }
            } label: {
                Label("Refresh", systemImage: "arrow.clockwise")
            }
            .labelStyle(.iconOnly)
            .help("Ask your providers, or only the one chosen in the filter, for their current models. Nothing is added to Codex.")
            .disabled(monitor.isDiscovering || bridge.operation != nil || bridge.installation != .bundled)
        }
        .labelsHidden()
        .onChange(of: navigation.modelFilter.account) { _ in refreshFailed = false }
    }

    /// The accounts that offer a listed model, in list order. The filtered one stays even without models.
    private func accounts(in entries: [ModelListEntry]) -> [String] {
        var seen: Set<String> = []
        let filtered = [navigation.modelFilter.account].compactMap { $0 }
        return (entries.map(\.identity.account) + filtered).filter { seen.insert($0).inserted }
    }

    /// Why the last refresh found nothing, about the account the list is filtered by when there is one.
    private var refreshFailure: String {
        guard let account = navigation.modelFilter.account else {
            if bridge.connections.contains(where: \.usesApiKey) {
                return "No command-line tool answered. To refresh API models, choose their account in the Provider filter."
            }
            return "No command-line tool answered. Check your sign-in or add an API account in Settings → Providers."
        }
        let name = accountNames[account] ?? account
        if bridge.connections.first(where: { $0.id == account })?.usesApiKey == true {
            return "\(name) did not answer. Check its API key and address in Providers, then refresh."
        }
        return "\(name) did not answer. Check that it is installed and signed in, then refresh."
    }

    /// Names by connection identifier.
    private var accountNames: [String: String] {
        BridgeProvider.names.merging(bridge.connections.map { ($0.id, $0.name) }) { $1 }
    }

    /// Explains that new models wait for a decision.
    private var newModelsBanner: some View {
        let count = services.newModels.count
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return HStack(spacing: 12) {
            Image(systemName: "sparkles").foregroundStyle(.purple).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("\(count) new model\(count == 1 ? "" : "s") from providers you already use. Nothing was added automatically.")
                    .fontWeight(.medium)
                Text("Turn a model on to add it to Codex. Dismissed models stay available in All.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("Dismiss All") {
                monitor.dismissNewModels()
                navigation.modelFilter.scope = .all
            }
        }
        .padding(12)
        .background(Color.purple.opacity(0.1), in: shape)
        .overlay(shape.strokeBorder(Color.purple.opacity(0.3), lineWidth: 0.5))
    }

    /// The column titles and the scrolling rows.
    private func table(
        _ entries: [ModelListEntry],
        duplicates: Set<ModelListEntry.ID>
    ) -> some View {
        let comparable = RouteComparison.comparableModels(in: bridge.snapshot?.models ?? [])
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return VStack(spacing: 0) {
            ModelTableRow {
                Color.clear.frame(height: 1)
            } model: {
                Text("Model")
            } route: {
                Text("Route")
            } name: {
                Text("Name in Codex")
            } context: {
                Text("Context")
            } capabilities: {
                Text("Capabilities")
            } price: {
                Text("Price / 1M")
                    .help("Dollars per million input and output tokens")
            }
            .font(.callout.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.vertical, 7)
            .accessibilityHidden(true)
            Divider()
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(entries) { entry in
                        ModelRow(
                            entry: entry,
                            isDuplicate: duplicates.contains(entry.id),
                            compare: entry.route.flatMap { route in
                                guard comparable.contains(route.model) else { return nil }
                                return { comparedModel = route.model }
                            },
                            bridge: bridge
                        )
                        if entry.id != entries.last?.id { Divider().padding(.leading, 12) }
                    }
                }
            }
            // Short lists end after their last row instead of stretching to the window.
            .frame(maxHeight: CGFloat(entries.count) * (ModelRow.height + 1))
        }
        .background(Color(nsColor: .controlBackgroundColor), in: shape)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
    }

    /// What the marks in the table mean.
    private func legend(showsDuplicates: Bool) -> some View {
        HStack(spacing: 14) {
            if showsDuplicates {
                HStack(spacing: 5) {
                    Capsule().fill(Color.accentColor).frame(width: 3, height: 12).accessibilityHidden(true)
                    Text("Same model on several routes. Give each its own name.")
                }
            }
            ForEach(ModelCapability.allCases) { Label($0.rawValue, systemImage: $0.symbol) }
        }
        .font(.callout)
        .foregroundStyle(.secondary)
    }

    /// Why the list is empty and what fills it.
    private var empty: some View {
        VStack(spacing: 8) {
            Text(emptyTitle).font(.headline)
            Text(emptyDetail).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: 380, maxHeight: .infinity)
        .frame(maxWidth: .infinity)
    }

    /// What is missing.
    private var emptyTitle: String {
        let filter = navigation.modelFilter
        if bridge.installation == .missing { return "The bridge is not installed" }
        if !filter.search.isEmpty || filter.account != nil || filter.capability != nil { return "No matching models" }
        switch filter.scope {
        case .all: return "No models yet"
        case .enabled: return "No models in Codex"
        case .new: return "No new models"
        }
    }

    /// The action that fills the list.
    private var emptyDetail: String {
        let filter = navigation.modelFilter
        if bridge.installation == .missing { return "Install it in General to choose models." }
        if !filter.search.isEmpty || filter.account != nil || filter.capability != nil { return "Change the search or the filters." }
        switch filter.scope {
        case .all: return "Open Settings → Providers → Add Provider to connect a command-line tool, an API key or OpenRouter."
        case .enabled:
            if bridge.needsFirstProvider { return "Open Settings → Providers → Add Provider to connect your first account." }
            return "Choose All and turn on the models you want."
        case .new: return "Models that your providers add will wait here until you decide."
        }
    }
}
