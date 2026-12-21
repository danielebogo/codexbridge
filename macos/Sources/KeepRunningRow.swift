import SwiftUI

/// Chooses whether the bridge starts on its own.
struct KeepRunningRow: View {
    /// Holds and saves the choice.
    @ObservedObject var bridge: BridgeController

    /// Whether a bridge that was running during the last change still handles errors as before.
    @State private var needsRestart = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding(
                get: { bridge.keepsRunning },
                set: { save($0) }
            )) {
                SettingsRowLabel(
                    title: "Keep the bridge running",
                    detail: bridge.keepsRunning
                        ? "Starts it at login and restarts it after an error, unless you stopped it."
                        : "After login, Codex uses OpenAI directly until you start the bridge. After an error, start or stop it to use Codex again."
                )
            }
            .disabled(bridge.installation != .bundled || bridge.operation != nil)
            if needsRestart {
                Text("Error recovery changes the next time the bridge starts.").font(.callout).foregroundStyle(.secondary)
            }
        }
        .onChange(of: bridge.snapshot?.pid) { _ in needsRestart = false }
    }

    /// Saves the choice without interrupting the bridge.
    private func save(_ isOn: Bool) {
        let isRunning = bridge.snapshot?.state == "running"
        Task {
            if await bridge.setKeepsRunning(isOn), isRunning { needsRestart = true }
        }
    }
}
