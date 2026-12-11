import AppKit
import SwiftUI

/// Owns the side panel of one view and keeps it beside that view.
final class SidePanelAnchor: NSView {
    /// The distance from the view to the edges of its window.
    var inset: CGFloat = 0

    /// Whether the side panel receives keyboard input.
    var takesFocus = false

    /// Runs when the user presses Escape in the side panel.
    var onCancel: () -> Void = {}

    /// What the side panel should show, or nil when it should be closed.
    private var content: AnyView?

    /// The side panel while it is open.
    private var panel: SidePanelWindow?

    /// Shows content in the side panel, or closes it.
    ///
    /// Applied after the current SwiftUI update, because showing a window lays out another view hierarchy.
    func present(_ content: AnyView?) {
        if content == nil && self.content == nil { return }
        self.content = content
        Task { update() }
    }

    /// Closes with the window, which the popover leaves without updating its SwiftUI views.
    override func viewWillMove(toWindow newWindow: NSWindow?) {
        super.viewWillMove(toWindow: newWindow)
        if newWindow == nil { closePanel() }
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    /// Closes the side panel at once and returns keyboard input to the window that opened it.
    func closePanel() {
        guard let panel else { return }
        self.panel = nil
        let parent = panel.parent
        let wasKey = panel.isKeyWindow
        parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        if wasKey { parent?.makeKey() }
    }

    /// Makes the side panel match the requested content.
    private func update() {
        guard let content, let window, window.isVisible, let screen = window.screen else {
            closePanel()
            return
        }
        let panel = panel ?? SidePanelWindow()
        self.panel = panel
        panel.onCancel = onCancel
        panel.appearance = window.effectiveAppearance
        panel.level = window.level
        panel.show(content)
        panel.setFrame(
            SidePanelPlacement.frame(
                size: panel.contentSize,
                row: window.convertToScreen(convert(bounds, to: nil)),
                inset: inset,
                screen: screen.visibleFrame
            ),
            display: true
        )
        if panel.parent == nil { window.addChildWindow(panel, ordered: .above) }
        if takesFocus && !panel.isKeyWindow { panel.makeKey() }
    }
}
