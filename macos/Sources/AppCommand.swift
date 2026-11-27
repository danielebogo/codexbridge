import Foundation

/// Runs a subprocess using the executable search paths available to the menu bar app.
enum AppCommand {
    /// Captures the command's exit status and combined output.
    struct Result: Sendable {
        /// The exit status reported by the subprocess.
        let exitCode: Int32

        /// The captured output bytes, unchanged for signed feeds.
        let data: Data

        /// Captured output as text for commands with a human-readable or JSON result.
        var text: String {
            String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// Controls subprocess environment and whether stderr is included in the result.
    struct Options {
        /// Display diagnostics for bridge actions, or retain only stdout for machine output.
        enum Output {
            case combined
            case standardOutput
        }

        /// Environment overrides passed to the child process.
        var environment: [String: String] = [:]

        /// Which output streams to capture.
        var output: Output = .combined
    }

    /// Collects command output off the main thread so the menu stays responsive.
    static func run(
        _ executable: URL,
        arguments: [String],
        from directory: URL,
        options: Options = Options()
    ) async throws -> Result {
        return try await Task.detached(priority: .userInitiated) {
            let home = FileManager.default.homeDirectoryForCurrentUser
            let process = Process()
            process.executableURL = executable
            process.arguments = arguments
            process.currentDirectoryURL = directory
            var environment = ProcessInfo.processInfo.environment
            let directories = [".grok/bin", ".local/bin", ".volta/bin"].map { home.appendingPathComponent($0).path }
            environment["PATH"] = (directories + ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":")
            environment.removeValue(forKey: "NODE_OPTIONS")
            environment.removeValue(forKey: "NODE_PATH")
            environment.removeValue(forKey: "CODEX_CLAUDE_BRIDGE_HOME")
            process.environment = environment.merging(options.environment) { _, value in value }
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = options.output == .combined ? pipe : FileHandle.nullDevice
            try process.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return Result(
                exitCode: process.terminationStatus,
                data: data
            )
        }.value
    }
}
