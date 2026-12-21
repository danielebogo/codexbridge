import SwiftUI

/// The name of a setting with an explanation below it.
struct SettingsRowLabel: View {
    /// What the setting controls.
    let title: String

    /// What it does, when that is not obvious.
    var detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            if let detail {
                Text(detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
