import SwiftUI

/// Chooses who answers: a provider from the list, or any API by its address.
struct AddProviderListStep: View {
    /// Holds the choice.
    @ObservedObject var flow: AddProviderFlow

    /// Supplies the accounts in use.
    @ObservedObject var bridge: BridgeController

    /// Text that narrows the list by name, company or identifier.
    @State private var search = ""

    var body: some View {
        VStack(spacing: 12) {
            TextField("Search providers", text: $search, prompt: Text("Search providers"))
                .textFieldStyle(.roundedBorder)
                .labelsHidden()
            if flow.providers == nil {
                ProgressView("Reading the list…").controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                list
                if let custom = flow.providers?.first(where: \.isCustom) { customRow(custom) }
            }
        }
        .disabled(flow.isBusy)
    }

    /// The providers with a form of their own, by name.
    private var matches: [ProviderListing] {
        (flow.providers ?? [])
            .filter { !$0.isCustom && $0.matches(search) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The list, or what to do when a search finds nothing.
    private var list: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return List(matches, selection: selection) { row($0).tag($0.id) }
            .listStyle(.plain)
            .overlay {
                if matches.isEmpty {
                    Text("No provider matches. If it offers an OpenAI-compatible API, use Custom provider.")
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(24)
                }
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(.primary.opacity(0.1), lineWidth: 0.5))
            .accessibilityLabel("Providers")
    }

    /// Selects a provider of the list. The custom one has its own row.
    private var selection: Binding<String?> {
        Binding(
            get: { flow.choice.flatMap { $0.isCustom ? nil : $0.id } },
            set: { id in
                guard let listing = flow.providers?.first(where: { $0.id == id }) else { return }
                Task { await flow.choose(listing) }
            }
        )
    }

    /// A provider with what it needs and what this Mac already has.
    private func row(_ listing: ProviderListing) -> some View {
        HStack(spacing: 11) {
            ProviderLogo(
                provider: listing.id,
                size: 28
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(listing.name)
                Text(listing.requirement).font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            chip(listing)
        }
        .frame(height: 42)
        .accessibilityElement(children: .combine)
    }

    /// How many accounts a provider has, or whether its tool is installed.
    @ViewBuilder private func chip(_ listing: ProviderListing) -> some View {
        let accounts = bridge.connections.filter { $0.provider == listing.id }.count
        if accounts > 0 {
            StatusChip(text: "✓ \(accounts) account\(accounts == 1 ? "" : "s")")
        } else if flow.tools?.contains(where: { $0.provider == listing.id && $0.path != nil }) == true {
            StatusChip(text: "Found on this Mac", tint: .green)
        }
    }

    /// The way to an API that is not in the list, always in sight.
    private func customRow(_ listing: ProviderListing) -> some View {
        let isSelected = flow.choice?.isCustom == true
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Button { Task { await flow.choose(listing) } } label: {
            HStack(spacing: 11) {
                ProviderLogo(
                    provider: listing.id,
                    size: 28
                )
                SettingsRowLabel(
                    title: listing.name,
                    detail: "Any OpenAI-compatible API, by address. Also for servers on this Mac."
                )
                Spacer()
            }
            .padding(.horizontal, 14)
            .frame(height: 54)
            .background(Color(nsColor: .controlBackgroundColor), in: shape)
            .overlay(shape.strokeBorder(isSelected ? Color.accentColor : .primary.opacity(0.1), lineWidth: isSelected ? 2 : 0.5))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
