import SwiftUI

/// The app's version, project and licenses.
struct AboutSettings: View {
    /// The public repository.
    private static let repository = "https://github.com/danielebogo/codexbridge"

    /// Software included in the app and its license.
    private static let acknowledgements = [
        ("Sparkle", "MIT"),
        ("Node.js", "MIT"),
        ("Lobe Icons", "MIT"),
    ]

    /// Supplies the version.
    @ObservedObject private var bridge: BridgeController

    /// Checks for updates.
    @ObservedObject private var updates: BridgeUpdates

    /// Observes the services it presents.
    init(services: AppServices) {
        bridge = services.bridge
        updates = services.updates
    }

    var body: some View {
        Form {
            Section {
                VStack(spacing: 4) {
                    AppIconImage(size: 80).padding(.bottom, 6)
                    Text("Codex Bridge").font(.title2.bold())
                    Text(version).foregroundStyle(.secondary).monospacedDigit().textSelection(.enabled)
                    Text("Use Claude, Grok, Gemini and more inside Codex.").font(.callout).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
            }
            Section {
                UpdateStatusRow(
                    updates: updates,
                    bridge: bridge
                )
            } header: {
                Text("Software Update")
            } footer: {
                Text("Updates are signed and delivered with Sparkle. Automatic checks are set in General.")
                    .foregroundStyle(.secondary)
            }
            Section("Project") {
                link("Source code", path: "")
                link("Report an issue", path: "/issues")
                link("MIT License", path: "/blob/main/LICENSE")
            }
            Section("Acknowledgements") {
                ForEach(Self.acknowledgements, id: \.0) { LabeledContent($0.0, value: $0.1) }
            }
        }
        .formStyle(.grouped)
    }

    /// The version with its build number.
    private var version: String {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        return "Version \(bridge.version)" + (build.map { " (\($0))" } ?? "")
    }

    /// A page of the repository.
    @ViewBuilder private func link(
        _ title: String,
        path: String
    ) -> some View {
        if let url = URL(string: Self.repository + path) {
            LabeledContent(title) {
                Link("Open on GitHub", destination: url).accessibilityLabel("\(title), open on GitHub")
            }
        }
    }
}
