import AppKit
import SwiftUI

/// Reports when the pointer enters or leaves the view it is placed behind.
///
/// Unlike `onHover`, it works while another app is active, which is usual for a menu bar panel.
struct PointerArea: NSViewRepresentable {
    /// Receives whether the pointer is inside.
    let onChange: (Bool) -> Void

    func makeNSView(context: Context) -> TrackingView {
        TrackingView()
    }

    func updateNSView(_ view: TrackingView, context: Context) {
        view.onChange = onChange
    }

    /// Tracks the pointer without taking clicks from the views in front.
    final class TrackingView: NSView {
        /// Receives whether the pointer is inside.
        var onChange: (Bool) -> Void = { _ in }

        override init(frame: NSRect) {
            super.init(frame: frame)
            addTrackingArea(NSTrackingArea(
                rect: .zero,
                options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                owner: self
            ))
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("Not loaded from a nib.")
        }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func mouseEntered(with event: NSEvent) { onChange(true) }

        override func mouseExited(with event: NSEvent) { onChange(false) }
    }
}
