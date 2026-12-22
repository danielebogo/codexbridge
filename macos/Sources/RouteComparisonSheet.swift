import SwiftUI

/// Shows the routes to one model side by side.
struct RouteComparisonSheet: View {
    /// The model and its routes, read again whenever the bridge reports a change.
    let comparison: RouteComparison

    /// Shows, hides and renames the routes.
    @ObservedObject var bridge: BridgeController

    /// Closes the sheet.
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                ProviderLogo(
                    provider: comparison.routes[0].provider,
                    size: 26
                )
                Text(comparison.name).font(.title3.weight(.semibold))
            }
            Text(comparison.summary(isVisible: bridge.isVisible))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ScrollView {
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: 2),
                    spacing: 12
                ) {
                    ForEach(comparison.routes) { route in
                        RouteCard(
                            route: route,
                            bridge: bridge
                        )
                    }
                }
            }
            HStack {
                if let issue = bridge.issue { Text(issue).foregroundStyle(.orange) }
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 720, height: comparison.routes.count > 2 ? 560 : 400)
    }
}
