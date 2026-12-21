import SwiftUI

/// Details of the running service and its log.
struct AdvancedSettings: View {
    /// Supplies the details and opens the log.
    @ObservedObject var bridge: BridgeController

    var body: some View {
        Form {
            Section("Service") {
                fact("Process", bridge.snapshot?.pid.map { String($0) })
                fact("Revision", bridge.snapshot?.revision.map { String($0.prefix(8)) })
                fact("Uptime", bridge.snapshot?.uptimeSeconds.map(Uptime.text))
            }
            Section("Diagnostics") {
                LabeledContent {
                    Button("Show in Finder") { bridge.revealLog() }
                    Button("View Log") { bridge.openLog() }
                } label: {
                    SettingsRowLabel(
                        title: "Bridge log",
                        detail: "Errors and the results of the actions you run here."
                    )
                }
            }
        }
        .formStyle(.grouped)
    }

    /// A value the user can copy, or a dash while the service does not report it.
    private func fact(
        _ name: String,
        _ value: String?
    ) -> some View {
        LabeledContent(name) {
            Text(value ?? "—").monospacedDigit().textSelection(.enabled)
        }
    }
}
