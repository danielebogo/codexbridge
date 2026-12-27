import SwiftUI

/// A labelled field of the connection forms, with a short explanation under it when it needs one.
struct AddProviderFormRow<Field: View>: View {
    /// What the field is called.
    let label: String

    /// What to enter, or why it matters.
    var hint: String?

    /// A page that helps to fill it in.
    var link: (title: String, page: URL)?

    /// The field.
    @ViewBuilder let field: Field

    var body: some View {
        GridRow {
            Text(label)
                .foregroundStyle(.secondary)
                .gridColumnAlignment(.trailing)
            VStack(alignment: .leading, spacing: 5) {
                field
                if hint != nil || link != nil {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let hint { Text(hint).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                        if let link { Link(link.title, destination: link.page).fixedSize() }
                    }
                    .font(.callout)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
