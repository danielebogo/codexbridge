/// Something a model supports that the user can filter by.
enum ModelCapability: String, CaseIterable, Identifiable {
    /// Adjustable thinking effort.
    case reasoning = "Reasoning"

    /// Pictures in the prompt.
    case images = "Images"

    /// The capability itself, which is unique.
    var id: Self { self }

    /// The SF Symbol that stands for it.
    var symbol: String {
        switch self {
        case .reasoning: return "brain"
        case .images: return "photo"
        }
    }
}
