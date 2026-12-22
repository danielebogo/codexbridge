import SwiftUI

/// Aligns the columns of the model table's title and rows.
struct ModelTableRow<Toggle: View, Model: View, Route: View, Name: View, Context: View, Capabilities: View, Price: View>: View {
    /// Whether the picker shows the model.
    @ViewBuilder let toggle: Toggle

    /// The provider's name and identifier.
    @ViewBuilder let model: Model

    /// The account that runs it.
    @ViewBuilder let route: Route

    /// The name in the picker.
    @ViewBuilder let name: Name

    /// The context window.
    @ViewBuilder let context: Context

    /// What it supports.
    @ViewBuilder let capabilities: Capabilities

    /// What a turn costs, or who pays for it.
    @ViewBuilder let price: Price

    var body: some View {
        HStack(spacing: 10) {
            toggle.frame(width: 34)
            model.frame(maxWidth: .infinity, alignment: .leading)
            route.frame(width: 150, alignment: .leading)
            name.frame(maxWidth: .infinity, alignment: .leading)
            context.frame(width: 58, alignment: .trailing)
            capabilities.frame(width: 84, alignment: .leading)
            price.frame(width: 104, alignment: .trailing)
        }
        .lineLimit(1)
        .padding(.horizontal, 12)
    }
}
