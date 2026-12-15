/// The panel sections a user or a notification can open.
enum BridgeSection: String, CaseIterable {
    /// Service status and controls.
    case bridge = "Bridge"

    /// Configured and newly discovered models.
    case models = "Models"

    /// Chat-specific and permanent folder permissions.
    case folderAccess = "Folder Access"

    /// The section to the left, or this one when it is the first.
    var previous: BridgeSection {
        Self.allCases.prefix { $0 != self }.last ?? self
    }

    /// The section to the right, or this one when it is the last.
    var next: BridgeSection {
        Self.allCases.drop { $0 != self }.dropFirst().first ?? self
    }
}
