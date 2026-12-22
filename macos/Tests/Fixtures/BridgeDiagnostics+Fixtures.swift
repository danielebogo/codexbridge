import Foundation

extension BridgeDiagnostics {
    /// What `app-state.js diagnostics` prints for a running bridge with one running and one waiting CLI turn.
    static let fixtureJSON = #"""
    {"running":true,"pid":4821,"uptimeSeconds":600,"cpu":{"percent":1.8},
     "memory":{"rssBytes":192937984,"heapUsedBytes":50331648},
     "claude":{"running":1,"waiting":1,"stopping":0,"compacting":0,"oldestWaitingSeconds":42},
     "turns":[
      {"turn":"turn_a","kind":"turn","pid":48211,"model":"claude-opus-5-5","state":"running","ageSeconds":134,"waitingSeconds":null,"cpuPercent":0.4,"rssBytes":222298112},
      {"turn":"turn_b","kind":"turn","pid":48390,"model":"claude-sonnet-5-5","state":"waiting","ageSeconds":38,"waitingSeconds":20}
     ],
     "websockets":{"clients":3,"upstreams":1,"unusedClients":0,"bufferedBytes":14336,
      "toClient":{"bufferedBytes":14336,"pendingBytes":0,"maxQueuedBytes":14336,"activeCount":0,"active":[],"episodes":2,"longestMs":1200,"peakBytes":9437184},
      "toUpstream":{"bufferedBytes":0,"pendingBytes":0,"maxQueuedBytes":0,"activeCount":0,"active":[],"episodes":0,"longestMs":0,"peakBytes":0}},
     "limits":{"maxConcurrentRequests":32,"maxNativeProcesses":32,"maxBufferedBytes":536870912,"maxWebSockets":null,"maxWebSocketQueueMessages":64,"bodyTimeoutMs":30000,"toolWaitTimeoutMs":86400000,"apiIdleTimeoutMs":300000,"keepAliveSeconds":15},
     "providers":[]}
    """#

    /// A running bridge using `cpu` percent of a core and `megabytes` of memory.
    static func fixture(
        cpu: Double = 1.8,
        megabytes: Int = 184
    ) throws -> BridgeDiagnostics {
        var report = try JSONDecoder().decode(BridgeDiagnostics.self, from: Data(fixtureJSON.utf8))
        report.cpu = .init(percent: cpu)
        report.memory = .init(rssBytes: megabytes * 1_048_576)
        return report
    }
}
