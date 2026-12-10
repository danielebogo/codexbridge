import AppKit
import SwiftUI

struct BridgeMenuView: View {
    @ObservedObject var bridge: BridgeController
    @ObservedObject var updates: BridgeUpdates
    @State private var selection: Section = .bridge

    /// Loads the packaged artwork directly so Icon Services cannot reframe the panel icon.
    private static let appIcon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns")
        .flatMap { NSImage(contentsOf: $0) }
        ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)

    private enum Section: String, CaseIterable {
        case bridge = "Bridge"
        case models = "Models"
    }

    private var running: Bool { bridge.snapshot?.state == "running" }
    private var managing: Bool { bridge.installation == .bundled }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            Picker("Section", selection: $selection) {
                ForEach(Section.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if selection == .bridge {
                serviceDetails
            } else {
                modelList
            }

            if let operation = bridge.operation {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(operation).foregroundStyle(.secondary)
                }
            } else if let issue = bridge.issue {
                Text(issue)
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            Divider()
            Button(updates.checking ? "Checking for Updates…" : "Check for Updates…") {
                Task { await updates.check(installedVersion: bridge.version) }
            }
            .buttonStyle(.borderless)
            .disabled(updates.checking)
            if let status = updates.status {
                Text(status)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack {
                Button { Task { await bridge.refresh() } } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                .keyboardShortcut("r")
                Button { bridge.openLog() } label: {
                    Label("Log", systemImage: "doc.text")
                }
                Spacer()
                Button("Quit") { NSApplication.shared.terminate(nil) }
                    .keyboardShortcut("q")
            }
            .buttonStyle(.borderless)
        }
        .padding(16)
        .frame(width: 355)
        .disabled(bridge.operation != nil)
    }

    private var header: some View {
        HStack(spacing: 11) {
            Image(nsImage: Self.appIcon)
                .resizable()
                .scaledToFit()
                // The bundled macOS icon includes an inset around the tile.
                .frame(width: 45, height: 45)
                .frame(width: 36, height: 36)
                .clipped()
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("Codex Bridge").font(.headline)
                HStack(spacing: 6) {
                    Circle().fill(running ? Color.green : Color.secondary.opacity(0.55))
                        .frame(width: 6, height: 6)
                    Text(statusLabel).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Text(bridge.version).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
        }
    }

    private var statusLabel: String {
        switch bridge.snapshot?.state {
        case "running": return "Running"
        case "stopped": return bridge.installation == .missing ? "Setup required" : "Stopped"
        case "unverified": return "Not responding"
        default: return bridge.operation == nil ? "Status unavailable" : "Checking"
        }
    }

    private var serviceDetails: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let snapshot = bridge.snapshot {
                if let port = snapshot.port, bridge.installation != .missing {
                    detail("Port", value: String(port))
                }
                if let pid = snapshot.pid {
                    detail("Process", value: String(pid))
                }
                if let uptime = snapshot.uptimeSeconds {
                    detail("Uptime", value: duration(uptime))
                }
                if let revision = snapshot.revision {
                    detail("Revision", value: String(revision.prefix(8)))
                }
            }
            if !bridge.inApplications && !managing {
                Text("Move Codex Bridge to Applications to set up the service.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            switch bridge.installation {
            case .missing:
                Button("Install Bridge") { Task { await bridge.installOrMigrate() } }
                    .buttonStyle(.borderedProminent).disabled(!bridge.inApplications)
            case .previous:
                Button("Migrate Existing Bridge") { Task { await bridge.installOrMigrate() } }
                    .buttonStyle(.borderedProminent).disabled(!bridge.inApplications)
            case .bundled:
                Button("Restart Bridge") { Task { await bridge.restart() } }
                    .buttonStyle(.bordered)
            }
            if managing || (bridge.installation == .previous && bridge.inApplications) {
                Text("Finish active Codex turns before restarting or migrating the bridge.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var modelList: some View {
        VStack(alignment: .leading, spacing: 10) {
            let models = bridge.snapshot?.models ?? []
            if models.isEmpty {
                Text("Sign in to Claude Code or Grok, then add models.")
                    .font(.callout).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(models) { model in
                            HStack(spacing: 8) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(model.name).lineLimit(1)
                                    Text(model.providerName).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 8)
                                if model.visible {
                                    Button { Task { await bridge.remove(model) } } label: {
                                        Image(systemName: "minus.circle")
                                    }
                                    .buttonStyle(.borderless)
                                    .help("Remove \(model.name) from the picker")
                                    .accessibilityLabel("Remove \(model.name)")
                                    .disabled(!managing)
                                } else {
                                    Text("Hidden").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 5)
                        }
                    }
                }
                .frame(maxHeight: 235)
            }
            Button { Task { await bridge.addModels() } } label: {
                Label("Add Models", systemImage: "plus")
            }
            .buttonStyle(.borderedProminent)
            .disabled(!managing)
        }
    }

    private func detail(_ label: String, value: String) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospacedDigit().textSelection(.enabled)
        }
        .font(.callout)
    }

    private func duration(_ seconds: Int) -> String {
        let format = DateComponentsFormatter()
        format.allowedUnits = [.day, .hour, .minute, .second]
        format.unitsStyle = .abbreviated
        format.maximumUnitCount = 2
        return format.string(from: TimeInterval(seconds)) ?? "\(seconds)s"
    }
}
