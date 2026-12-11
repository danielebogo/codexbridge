import AppKit
import SwiftUI
import Testing

/// Hosts a view in a window beyond the edges of the screen.
@MainActor
final class PanelTestWindow: NSWindow {
    /// Keeps the window off the screen.
    override func constrainFrameRect(
        _ frameRect: NSRect,
        to screen: NSScreen?
    ) -> NSRect {
        frameRect
    }

    /// Lays out a view at the width of the panel.
    convenience init(_ view: some View) {
        _ = NSApplication.shared
        let host = NSHostingView(rootView: AnyView(view.frame(width: PanelLayout.width)))
        self.init(
            contentRect: CGRect(origin: .zero, size: host.fittingSize),
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        isReleasedWhenClosed = false
        contentView = host
        host.layoutSubtreeIfNeeded()
        // Buttons ignore clicks until their window has been ordered in.
        setFrameOrigin(CGPoint(x: -20_000, y: -20_000))
        orderBack(nil)
    }

    /// Clicks a point measured from the window's bottom left corner.
    func click(_ point: CGPoint) throws {
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            let event = NSEvent.mouseEvent(
                with: type,
                location: point,
                modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: windowNumber,
                context: nil,
                eventNumber: 0,
                clickCount: 1,
                pressure: type == .leftMouseDown ? 1 : 0
            )
            sendEvent(try #require(event))
        }
    }
}
