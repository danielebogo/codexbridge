import AppKit
import SwiftUI

/// The app's icon without the inset that macOS leaves around the tile. Decorative, beside the app's name.
struct AppIconImage: View {
    /// Loads the packaged artwork directly so Icon Services cannot reframe it.
    private static let icon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns")
        .flatMap { NSImage(contentsOf: $0) }
        ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)

    /// The side of the visible tile.
    let size: CGFloat

    var body: some View {
        Image(nsImage: Self.icon)
            .resizable()
            .scaledToFit()
            .frame(width: size * 1.25, height: size * 1.25)
            .frame(width: size, height: size)
            .clipped()
            .accessibilityHidden(true)
    }
}
