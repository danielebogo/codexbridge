import Foundation

/// The running bridge's resources, as `app-state.js diagnostics` reports them.
///
/// It holds counts, sizes, process IDs and model names only, never prompts or replies. Fields an older bridge
/// does not report decode as nil.
struct BridgeDiagnostics: Decodable, Equatable {
    /// The bridge's share of one core since the previous read.
    struct CPU: Decodable, Equatable {
        /// Percent of one core, so a busy bridge on several cores can exceed 100.
        let percent: Double
    }

    /// Memory held by the bridge process.
    struct Memory: Decodable, Equatable {
        /// Resident memory in bytes.
        let rssBytes: Int
    }

    /// CLI processes by what they are doing.
    struct Processes: Decodable, Equatable {
        /// Processes working on a turn.
        let running: Int

        /// Processes waiting for Codex to return a tool result.
        let waiting: Int
    }

    /// One CLI process the bridge started for a turn or a compaction.
    struct Turn: Decodable, Equatable, Identifiable {
        /// The bridge's own identifier for the process, unrelated to the conversation.
        let turn: String

        /// The process ID, or nil before the process started.
        let pid: Int?

        /// The provider's model name.
        let model: String?

        /// `running`, `waiting` or `stopping`.
        let state: String

        /// Seconds since the process started.
        let ageSeconds: Int

        /// Seconds it has waited for Codex to return a tool result, or nil while it works.
        let waitingSeconds: Int?

        /// The process's share of one core, or nil when ps could not read it.
        let cpuPercent: Double?

        /// Resident memory in bytes, or nil when ps could not read it.
        let rssBytes: Int?

        /// Identifies the row.
        var id: String { turn }

        /// Whether the process waits for Codex to return a tool result.
        var isWaiting: Bool { state == "waiting" }
    }

    /// Messages queued in one direction across every WebSocket.
    struct Queue: Decodable, Equatable {
        /// Bytes handed to the sockets and not yet sent.
        let bufferedBytes: Int

        /// Sockets whose queue is at or above 8 MiB right now.
        let activeCount: Int?

        /// Times a socket's queue reached 8 MiB, or nil from an older bridge.
        let episodes: Int?

        /// Milliseconds of the longest of those episodes.
        let longestMs: Int?

        /// The largest queue seen on one socket in those episodes, in bytes.
        let peakBytes: Int?
    }

    /// The WebSockets open through the bridge.
    struct Sockets: Decodable, Equatable {
        /// Connections from Codex.
        let clients: Int

        /// Connections from the bridge to a provider.
        let upstreams: Int

        /// Messages for Codex.
        let toClient: Queue

        /// Messages for the providers.
        let toUpstream: Queue
    }

    /// The limits in force, which change in `config.json` and take effect after a restart.
    struct Limits: Decodable, Equatable {
        /// Requests the bridge handles at once.
        let maxConcurrentRequests: Int?

        /// CLI processes the bridge runs at once.
        let maxNativeProcesses: Int?

        /// Bytes the bridge may hold for requests and replies.
        let maxBufferedBytes: Int?

        /// Open WebSockets, or nil when unlimited.
        let maxWebSockets: Int?

        /// Milliseconds a request body may take to arrive.
        let bodyTimeoutMs: Int?

        /// Milliseconds a CLI waits for Codex to return a tool result.
        let toolWaitTimeoutMs: Int?

        /// Milliseconds an API provider may stay silent during a reply.
        let apiIdleTimeoutMs: Int?
    }

    /// False when the bridge is not running, and every other field is then empty.
    let running: Bool

    /// Processor use, or nil from an older bridge.
    var cpu: CPU?

    /// Memory use.
    var memory: Memory?

    /// CLI process counts.
    let claude: Processes?

    /// Each CLI process, oldest first.
    let turns: [Turn]

    /// WebSocket connections and queues.
    let websockets: Sockets?

    /// Limits in force, or nil from an older bridge.
    let limits: Limits?

    /// The report's fields, read by the decoder below.
    private enum CodingKeys: String, CodingKey {
        case running, cpu, memory, claude, turns, websockets, limits
    }

    /// Decodes a report, treating a missing process list as empty.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        running = try container.decode(Bool.self, forKey: .running)
        cpu = try container.decodeIfPresent(CPU.self, forKey: .cpu)
        memory = try container.decodeIfPresent(Memory.self, forKey: .memory)
        claude = try container.decodeIfPresent(Processes.self, forKey: .claude)
        turns = try container.decodeIfPresent([Turn].self, forKey: .turns) ?? []
        websockets = try container.decodeIfPresent(Sockets.self, forKey: .websockets)
        limits = try container.decodeIfPresent(Limits.self, forKey: .limits)
    }
}
