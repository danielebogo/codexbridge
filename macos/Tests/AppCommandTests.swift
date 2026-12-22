import Foundation
import Testing

struct AppCommandTests {
    private let shell = URL(fileURLWithPath: "/bin/sh")

    @Test func test_run_input_reachesStandardInputButNotTheArguments() async throws {
        let result = try await AppCommand.run(
            shell,
            arguments: ["-c", "cat; echo \" $#\""],
            from: URL(fileURLWithPath: "/"),
            input: Data("sk-test-key".utf8)
        )

        #expect(result.text == "sk-test-key 0")
    }

    @Test func test_run_commandThatHangs_endsAtItsTimeout() async throws {
        let result = try await AppCommand.run(shell, arguments: ["-c", "exec sleep 30"], from: URL(fileURLWithPath: "/"), timeout: 0.2)

        #expect(result.exitCode != 0)
    }

    @Test func test_run_cancelledTask_terminatesTheCommand() async throws {
        let shell = shell
        let started = Date()
        let task = Task {
            try await AppCommand.run(shell, arguments: ["-c", "exec sleep 30"], from: URL(fileURLWithPath: "/"))
        }
        try await Task.sleep(for: .milliseconds(300))

        task.cancel()
        _ = try? await task.value

        #expect(Date().timeIntervalSince(started) < 10)
    }

    @Test func test_run_processCancelledBeforeLaunch_neverStarts() throws {
        let marker = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/touch")
        process.arguments = [marker.path]
        let cancellable = CancellableProcess(process)

        cancellable.cancel()

        #expect(throws: CancellationError.self) { try cancellable.run() }
        #expect(!FileManager.default.fileExists(atPath: marker.path))
    }

    @Test func test_run_taskCancelledWhileStarting_returnsPromptly() async {
        let shell = shell
        let started = Date()

        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<40 {
                group.addTask {
                    _ = try? await AppCommand.run(shell, arguments: ["-c", "exec sleep 30"], from: URL(fileURLWithPath: "/"))
                }
            }
            group.cancelAll()
        }

        #expect(Date().timeIntervalSince(started) < 10)
    }
}
