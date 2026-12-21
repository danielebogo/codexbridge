import Foundation

/// A script that Terminal runs when it is opened, so the app needs no permission to control Terminal.
enum TerminalCommand {
    /// Writes a script that runs one command and then deletes itself.
    ///
    /// - Returns: A file only the current user can read. Opening it starts the command.
    static func write(
        _ executable: URL,
        arguments: [String]
    ) throws -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Codex Bridge Sign-In \(UUID().uuidString).command")
        let command = ([executable.path] + arguments).map(quoted).joined(separator: " ")
        let script = """
        #!/bin/sh
        rm -f -- "$0"
        clear
        if \(command); then
          printf '\\nYou can close this window and return to Codex Bridge.\\n'
        else
          printf '\\nThe sign-in did not finish. Close this window and try again from Codex Bridge.\\n'
        fi

        """
        let created = FileManager.default.createFile(
            atPath: file.path,
            contents: Data(script.utf8),
            attributes: [.posixPermissions: 0o700]
        )
        if !created { throw CocoaError(.fileWriteUnknown) }
        return file
    }

    /// Protects an argument from the shell.
    private static func quoted(_ argument: String) -> String {
        "'\(argument.replacingOccurrences(of: "'", with: "'\\''"))'"
    }
}
