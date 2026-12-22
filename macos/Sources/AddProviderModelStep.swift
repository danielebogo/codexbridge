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
        let models = query.isEmpty ? offered : offered.filter { $0.name.localizedCaseInsensitiveContains(query) || $0.id.model.localizedCaseInsensitiveContains(query) }
        VStack(alignment: .leading, spacing: 12) {
            Label {
                Text("Connected. \(offered.count) model\(offered.count == 1 ? "" : "s") found. Pick the ones Codex should see. You can change this later in Models.")
            } icon: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            }
            if offered.count > 10 {
                TextField("Filter", text: $filter, prompt: Text("Filter \(offered.count) models"))
                    .textFieldStyle(.roundedBorder)
            }
            LazyVStack(spacing: 0) {
                ForEach(models, id: \.id) { model in
                    Toggle(isOn: isChosen(model.id.model)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.name)
                            Text(model.id.model).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .toggleStyle(.checkbox)
                    .padding(.horizontal, 14)
                    .frame(height: 46)
                    if model.id != models.last?.id { Divider().padding(.leading, 14) }
                }
            }
            .modifier(CardBackground())
            Text("\(flow.chosenModels.count) of \(offered.count) selected").font(.callout).foregroundStyle(.secondary)
        }
        .disabled(flow.isBusy)
    }

    /// Adds a model to the choice or takes it out.
    private func isChosen(_ model: String) -> Binding<Bool> {
        Binding(
            get: { flow.chosenModels.contains(model) },
            set: { if $0 { flow.chosenModels.insert(model) } else { flow.chosenModels.remove(model) } }
        )
    }
}
