import AppKit
import SwiftUI

/// Shows the command-line tool a provider runs through, or how to get it.
struct AddProviderToolCard: View {
    /// Where the supported tools explain their installation.
    private static let installationGuide = URL(string: "https://github.com/danielebogo/codexbridge#provider-discovery-and-optional-configuration")!

    /// Knows the installed tools.
    @ObservedObject var flow: AddProviderFlow

    /// Knows whether the tool is signed in.
    @ObservedObject var monitor: BridgeMonitor

    var body: some View {
        if let tool = flow.tool {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 11) {
                    ProviderLogo(
                        provider: tool.provider,
                        size: 28
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tool.name)
                        if let location = tool.location {
                            Text(location)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Spacer()
                    chip(tool)
                }
                .padding(.horizontal, 14)
                .frame(height: 52)
                .modifier(CardBackground())
                HStack(spacing: 4) {
                    if tool.path == nil { Link("Install it", destination: Self.installationGuide) }
                    Text(tool.path == nil ? "or" : "Installed elsewhere?").foregroundStyle(.secondary)
                    Button("choose a binary…") { chooseBinary(tool) }.buttonStyle(.link).disabled(flow.isBusy)
                }
                .font(.callout)
            }
        } else if flow.tools == nil {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Looking for its command-line tool…").foregroundStyle(.secondary)
            }
        } else {
            Button("Look Again") { Task { await flow.loadTools() } }
        }
    }

    /// The state of a tool's default login, or whether the tool is installed when a key replaces the login.
    @ViewBuilder private func chip(_ tool: ProviderTool) -> some View {
        if tool.path == nil {
            StatusChip(text: "Not installed")
        } else if flow.isUsingKey {
            StatusChip(text: "Installed", tint: .green)
        } else if flow.isAdded(tool.provider) {
            StatusChip(text: "Added")
        } else {
            switch monitor.accountStates[tool.provider] {
            case .signedIn: StatusChip(text: "Signed in", tint: .green)
            case .signedOut: StatusChip(text: "Not signed in", tint: .orange)
            default: EmptyView()
            }
        }
    }

    /// Asks for a tool installed in an unusual place.
    private func chooseBinary(_ tool: ProviderTool) {
        let panel = NSOpenPanel()
        panel.message = "Choose the \(tool.command) command."
        panel.prompt = "Choose"
        panel.showsHiddenFiles = true
        panel.canChooseDirectories = false
        // The command's name tells which tool it is, and a link can have another one.
        panel.resolvesAliases = false
        if panel.runModal() == .OK, let file = panel.url { Task { await flow.locateTool(at: file) } }
    }
}
