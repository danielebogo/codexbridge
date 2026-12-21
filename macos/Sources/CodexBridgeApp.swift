import AppKit
import SwiftUI

/// Runs as a menu bar app and leaves the launch agent independent of the UI.
@main
struct CodexBridgeApp: App {
    /// Keeps the AppKit status item, its popover and the Settings window alive for the app session.
    @NSApplicationDelegateAdaptor(BridgeMenuBar.self) private var menuBar

    /// The app delegate owns every window, so this scene only supplies the menu commands.
    var body: some Scene {
        Settings { EmptyView() }
            .commands {
                CommandGroup(replacing: .appSettings) {
                    Button("Settings…") { menuBar.showSettings() }
                        .keyboardShortcut(",")
                }
            }
    }
}
