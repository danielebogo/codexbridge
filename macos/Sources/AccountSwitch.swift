import SwiftUI

/// Offers an account's models to Codex, or takes them all out without losing the choice of each one.
struct AccountSwitch: View {
    /// The account to turn on or off.
    let connection: BridgeConnection

    /// Applies the change.
    @ObservedObject var bridge: BridgeController

    var body: some View {
        Toggle(
            "Use \(connection.name) in Codex",
            isOn: Binding(
                get: { bridge.isEnabled(connection) },
                set: { isOn in
                    Task {
                        await bridge.setEnabled(
                            isOn,
                            of: connection
                        )
                    }
                }
            )
        )
        .toggleStyle(.switch)
        .labelsHidden()
        .disabled(bridge.installation != .bundled || bridge.operation != nil)
        .help("Models leave the Codex picker while this is off. Existing chats keep working.")
    }
}
