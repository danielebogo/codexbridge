/// The panel sections a user or a notification can open.
enum BridgeSection: String, CaseIterable {
    /// Service status and controls.
    case bridge = "Bridge"

    /// Configured and newly discovered models.
    case models = "Models"
}
