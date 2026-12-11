import AppKit
import SwiftUI

/// A window without a frame or a background that never activates the app.
final class SidePanelWindow: NSPanel {
    /// Runs when the user presses Escape.
    var onCancel: () -> Void = {}

    /// Displays the SwiftUI content.
    private let host = ClickThroughHostingView(rootView: AnyView(EmptyView()))

    /// Creates a hidden window.
    init() {
        super.init(
            contentRect: .zero,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        animationBehavior = .none

        contentView = host
    }

    /// The size the content needs.
    var contentSize: CGSize { host.fittingSize }

    /// Borderless windows otherwise refuse keyboard input.
    override var canBecomeKey: Bool { true }

    override func cancelOperation(_ sender: Any?) { onCancel() }

    /// Replaces the content.
    func show(_ content: AnyView) {
        host.rootView = content
    }

    /// Lets the first click reach a control, although the window is not key yet.
    private final class ClickThroughHostingView: NSHostingView<AnyView> {
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    }
}
