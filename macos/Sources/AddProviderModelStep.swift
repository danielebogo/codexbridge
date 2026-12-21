import SwiftUI

/// Chooses the first models of a connected account. None is chosen in advance.
struct AddProviderModelStep: View {
    /// Holds the choice.
    @ObservedObject var flow: AddProviderFlow

    var body: some View {
        let models = flow.offeredModels
        VStack(alignment: .leading, spacing: 12) {
            Label {
                Text("Connected. \(models.count) model\(models.count == 1 ? "" : "s") found. Pick the ones Codex should see. You can change this later in Models.")
            } icon: {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            }
            VStack(spacing: 0) {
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
            Text("\(flow.chosenModels.count) of \(models.count) selected").font(.callout).foregroundStyle(.secondary)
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
