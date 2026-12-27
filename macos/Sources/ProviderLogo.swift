import AppKit
import SwiftUI

/// A provider's mark on a small tile. Decorative, because its name is always beside it.
struct ProviderLogo: View {
    /// The provider's identifier in the bridge configuration.
    let provider: String

    /// The side of the tile.
    let size: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size / 4, style: .continuous)
        mark
            .frame(width: size * 0.62, height: size * 0.62)
            .frame(width: size, height: size)
            .background(.white, in: shape)
            .overlay(shape.strokeBorder(.black.opacity(0.12), lineWidth: 0.5))
            .accessibilityHidden(true)
    }

    /// The mark, which keeps its contrast because the tile is white in both appearances.
    @ViewBuilder private var mark: some View {
        switch provider {
        case "claude": Image("ProviderClaude").resizable().scaledToFit()
        case "grok": Image("ProviderGrok").resizable().scaledToFit().foregroundStyle(.black)
        case "antigravity": Image("ProviderAntigravity").resizable().scaledToFit()
        default:
            if NSImage(named: "provider-\(provider)") != nil {
                // Template marks take the color. The others keep their own.
                Image("provider-\(provider)").resizable().scaledToFit().foregroundStyle(.black)
            } else {
                Image(systemName: "network").resizable().scaledToFit().foregroundStyle(.gray)
            }
        }
    }
}
