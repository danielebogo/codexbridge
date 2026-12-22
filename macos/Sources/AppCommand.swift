import Foundation

/// Runs a subprocess using the executable search paths available to the menu bar app.
enum AppCommand {
    /// Captures the command's exit status and combined output.
    struct Result: Sendable {
        /// The exit status reported by the subprocess.
        let exitCode: Int32

        /// Standard output and diagnostics, trimmed for display or decoding.
        let text: String
    }

    /// Collects command output off the main thread so the menu stays responsive.
    ///
    /// Cancelling the calling task terminates the subprocess, so unattended checks end with the app.
    /// - Parameter timeout: Seconds before an unattended command is terminated. Service changes run without one.
    /// - Parameter input: Data for the command's standard input, such as a secret that must not appear in its arguments.
    static func run(
        _ executable: URL,
        arguments: [String],
        from directory: URL,
        timeout: TimeInterval? = nil,
        input: Data? = nil
    ) async throws -> Result {
        let process = Process()
        let cancellable = CancellableProcess(process)
        return try await withTaskCancellationHandler {
            try await Task.detached(priority: .userInitiated) {
                let home = FileManager.default.homeDirectoryForCurrentUser
                process.executableURL = executable
                process.arguments = arguments
                process.currentDirectoryURL = directory
                var environment = ProcessInfo.processInfo.environment
                let directories = [".grok/bin", ".local/bin", ".volta/bin"].map { home.appendingPathComponent($0).path }
                environment["PATH"] = (directories + ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":")
                environment.removeValue(forKey: "NODE_OPTIONS")
                environment.removeValue(forKey: "NODE_PATH")
                environment.removeValue(forKey: "CODEX_CLAUDE_BRIDGE_HOME")
                process.environment = environment
                let pipe = Pipe()
                process.standardOutput = pipe
                process.standardError = pipe
                let standardInput = input.map { _ in Pipe() }
                if let standardInput { process.standardInput = standardInput }
                try cancellable.run()
                if let input, let standardInput {
                    standardInput.fileHandleForWriting.write(input)
                    try? standardInput.fileHandleForWriting.close()
                }
                let deadline = DispatchWorkItem { cancellable.cancel() }
                if let timeout {
                    DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: deadline)
                }
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                deadline.cancel()
                return Result(
                    exitCode: process.terminationStatus,
                    text: String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                )
            }.value
        } onCancel: {
            cancellable.cancel()
        }
    }
}
