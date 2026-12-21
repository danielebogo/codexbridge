import SwiftUI

/// Shows the local port and changes it after a confirmation.
struct PortRow: View {
    /// Ports a user's own service can use.
    private static let allowed = 1024...65535

    /// The port in use.
    let port: Int

    /// Moves the bridge.
    @ObservedObject var bridge: BridgeController

    /// The text being edited.
    @State private var draft: String

    /// Whether the change is waiting for confirmation.
    @State private var isConfirming = false

    /// Whether Codex still has to be reopened after a change made here.
    @State private var needsCodexRestart = false

    /// Starts from the port in use.
    init(
        port: Int,
        bridge: BridgeController
    ) {
        self.port = port
        self.bridge = bridge
        _draft = State(initialValue: String(port))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                HStack {
                    TextField("Port", text: $draft)
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .frame(width: 76)
                        .onSubmit { if newPort != nil { isConfirming = true } }
                        .onExitCommand { draft = String(port) }
                    if draft != String(port) {
                        Button("Change…") { isConfirming = true }.disabled(newPort == nil)
                    }
                }
                .disabled(bridge.installation != .bundled || bridge.operation != nil)
            } label: {
                SettingsRowLabel(
                    title: "Port",
                    detail: "Codex connects to the bridge on this local port. Changing it restarts the bridge."
                )
            }
            if draft != String(port), newPort == nil {
                Text("Enter a number from 1024 to 65535.").font(.callout).foregroundStyle(.orange)
            } else if needsCodexRestart {
                Text("Quit and reopen Codex to connect to the new port.").font(.callout).foregroundStyle(.orange)
            }
        }
        .onChange(of: port) { draft = String($0) }
        .alert("Change the port to \(draft)?", isPresented: $isConfirming) {
            Button("Change Port", role: .destructive) { change() }
            Button("Cancel", role: .cancel) { draft = String(port) }
        } message: {
            Text("\(ServiceStatus.interruption(activeTurns: bridge.snapshot?.activeTurns)) Codex stays disconnected until you quit and reopen it.")
        }
    }

    /// The entered port, or nil when it is not a different valid one.
    private var newPort: Int? { Self.port(from: draft).flatMap { $0 == port ? nil : $0 } }

    /// Reads a port a user's own service can use, without signs, spaces or separators.
    static func port(from text: String) -> Int? {
        guard text.allSatisfy({ $0.isASCII && $0.isNumber }), let port = Int(text), allowed.contains(port) else { return nil }
        return port
    }

    /// Applies the confirmed port, or returns to the one still in use.
    private func change() {
        guard let newPort else { return }
        Task {
            if await bridge.changePort(to: newPort) {
                needsCodexRestart = true
            } else {
                draft = String(port)
            }
        }
    }
}
