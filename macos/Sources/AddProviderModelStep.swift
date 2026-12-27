import SwiftUI

/// Chooses the first models of a connected account. None is chosen in advance.
struct AddProviderModelStep: View {
    /// Holds the choice.
    @ObservedObject var flow: AddProviderFlow

    /// Text that narrows a long list, such as OpenRouter's, by name or identifier.
    @State private var filter = ""

    var body: some View {
        let offered = flow.offeredModels
        let query = filter.trimmingCharacters(in: .whitespaces)
        let models = query.isEmpty ? offered : offered.filter { $0.name.localizedCaseInsensitiveContains(query) || $0.model.localizedCaseInsensitiveContains(query) }
        VStack(alignment: .leading, spacing: 12) {
            Label {
                Text("\(flow.isKeyUnproved ? "" : "Connected. ")\(offered.count) model\(offered.count == 1 ? "" : "s") found. Pick the ones Codex should see. You can change this later in Models.")
            } icon: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(flow.isKeyUnproved ? Color.secondary : .green)
            }
            if flow.isKeyUnproved {
                Label {
                    Text("The key could not be checked. A wrong key would show only at your first message.")
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if let note = flow.choice?.note ?? flow.choice?.warning {
                Label {
                    Text(note)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if offered.count > 10 {
                TextField("Filter", text: $filter, prompt: Text("Filter \(offered.count) models"))
                    .textFieldStyle(.roundedBorder)
            }
            LazyVStack(spacing: 0) {
                ForEach(models, id: \.model) { model in
                    Toggle(isOn: isChosen(model.model)) {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(model.name)
                                Text(model.model).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            details(of: model)
                        }
                        .contentShape(Rectangle())
                    }
                    .toggleStyle(.checkbox)
                    .padding(.horizontal, 14)
                    .frame(height: 46)
                    if model.model != models.last?.model { Divider().padding(.leading, 14) }
                }
            }
            .modifier(CardBackground())
            Text("\(flow.chosenModels.count) of \(offered.count) selected").font(.callout).foregroundStyle(.secondary)
        }
        .disabled(flow.isBusy)
    }

    /// What an API reported about a model: its context, picture input and price. A CLI reports none of them.
    @ViewBuilder private func details(of model: ModelCatalog.Entry) -> some View {
        HStack(spacing: 10) {
            if let context = model.contextSummary {
                Text(context).monospacedDigit().foregroundStyle(.secondary)
            }
            if model.images == true {
                Image(systemName: "photo")
                    .foregroundStyle(.secondary)
                    .help("Reads images")
                    .accessibilityLabel("Reads images")
            }
            if let pricing = model.pricing {
                if pricing.isFree {
                    StatusChip(text: "Free · may log", tint: .orange)
                        .help("Free endpoints may record prompts and responses.")
                } else {
                    Text(pricing.summary)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .help("Dollars per million input and output tokens")
                }
            }
        }
        .font(.callout)
        .lineLimit(1)
        .fixedSize()
    }

    /// Adds a model to the choice or takes it out.
    private func isChosen(_ model: String) -> Binding<Bool> {
        Binding(
            get: { flow.chosenModels.contains(model) },
            set: { if $0 { flow.chosenModels.insert(model) } else { flow.chosenModels.remove(model) } }
        )
    }
}
