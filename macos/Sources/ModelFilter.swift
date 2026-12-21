import Foundation

/// Narrows the models listed in Settings.
struct ModelFilter: Equatable {
    /// Which part of the list to show.
    enum Scope: String, CaseIterable, Identifiable {
        /// Every model a connected provider offers.
        case all = "All"

        /// Models shown in the Codex picker.
        case enabled = "Enabled"

        /// Models that appeared since the user last decided.
        case new = "New"

        /// The scope itself, which is unique.
        var id: Self { self }
    }

    /// Which part of the list to show.
    var scope = Scope.enabled

    /// The connection to show, or nil for all of them.
    var account: String?

    /// What the models must support, or nil for anything.
    var capability: ModelCapability?

    /// Words to find in the model's names, identifier or connection.
    var search = ""

    /// Returns the entries that match every criterion, in their original order.
    ///
    /// - Parameter isEnabled: Whether the picker shows an entry.
    /// - Parameter accountName: The name of an entry's connection, which the search also covers.
    func apply(
        to entries: [ModelListEntry],
        isEnabled: (ModelListEntry) -> Bool,
        accountName: (ModelListEntry) -> String
    ) -> [ModelListEntry] {
        let words = search.split(whereSeparator: \.isWhitespace)
        return entries.filter { entry in
            if let account, entry.identity.account != account { return false }
            if let capability, !entry.capabilities.contains(capability) { return false }
            switch scope {
            case .all: break
            case .enabled: if !isEnabled(entry) { return false }
            case .new: if !entry.isNew { return false }
            }
            let text = [
                entry.name,
                entry.route?.name,
                entry.identity.model,
                accountName(entry),
            ].compactMap { $0 }.joined(separator: "\n")
            return words.allSatisfy { text.localizedStandardContains($0) }
        }
    }
}
