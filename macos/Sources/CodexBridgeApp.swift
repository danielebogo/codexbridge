import AppKit
import SwiftUI

/// Runs as a menu bar app and leaves the launch agent independent of the UI.
@main
struct CodexBridgeApp: App {
    /// Keeps the AppKit status item and its popover alive for the app session.
    @NSApplicationDelegateAdaptor(BridgeMenuBar.self) private var menuBar

    /// The status item opens the interface, so the app needs no regular window.
    var body: some Scene {
        Settings { EmptyView() }
    }
}
