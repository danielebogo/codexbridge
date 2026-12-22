import Foundation

/// The bridge's resource use at one moment, kept for the Advanced page's sparklines.
struct DiagnosticsSample: Equatable, Identifiable {
    /// When it was read.
    let date: Date

    /// The bridge's share of one core.
    let cpuPercent: Double

    /// Resident memory in bytes.
    let memoryBytes: Int

    /// Open WebSockets in both directions.
    let sockets: Int

    /// Running and waiting CLI processes.
    let processes: Int

    /// Identifies the point on a chart.
    var id: Date { date }
}
