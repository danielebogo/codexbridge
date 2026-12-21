import SwiftUI

/// Shows how the bridge reaches a provider, so accounts with similar names can be told apart.
struct MethodChip: View {
    /// The method, or nil when this app does not know it.
    let method: BridgeConnection.Method?

    var body: some View {
        switch method {
        case .cli: StatusChip(text: "CLI", tint: .indigo)
        case .api: StatusChip(text: "API", tint: .teal)
        case .openRouter: StatusChip(text: "ROUTER", tint: .orange)
        case nil: EmptyView()
        }
    }
}
