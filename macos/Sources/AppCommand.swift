import Foundation

/// Runs a subprocess using the executable search paths available to the menu bar app.
enum AppCommand {
    /// Captures the command's exit status and combined output.
    struct Result: Sendable {
        /// The exit status reported by the subprocess.
        let exitCode: Int32

        /// The command's stdout and stderr, with surrounding whitespace removed.
        let text: String
    }

    /// Collects command output off the main thread so the menu stays responsive.
    static func run(
        _ executable: URL,
        arguments: [String],
        from directory: URL,
        environment overrides: [String: String] = [:]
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
            process.environment = environment.merging(overrides) { _, value in value }
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            try process.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return Result(
                exitCode: process.terminationStatus,
                text: String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            )
        }.value
    }
}
