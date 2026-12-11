import SwiftUI

/// Lists newly discovered models in a bounded area, so a large catalog cannot push the panel's actions off screen.
struct NewModelNames: View {
    /// Display names in the order they were discovered.
    let names: [String]

    var body: some View {
        ScrollView {
            Text("New: \(names.formatted(.list(type: .and)))")
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        // A partly visible line shows that the list scrolls.
        .frame(maxHeight: 72)
        // A scroll view otherwise gives up all its height to its neighbors.
        .fixedSize(horizontal: false, vertical: true)
    }
}
