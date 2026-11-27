import Foundation
import Network

/// Serves one immutable, signed appcast on loopback for the duration of an update check.
final class UpdateFeedServer {
    /// Binds the listener exclusively to the local machine.
    private let listener: NWListener

    /// Owns all listener and connection callbacks.
    private let queue = DispatchQueue(label: "com.danielebogo.codexbridge.update-feed")

    /// Gives each update check a fresh, unguessable HTTP path.
    private let path = "/\(UUID().uuidString)/appcast.xml"

    /// The successful response includes the signed bytes without decoding or trimming.
    private let response: Data

    /// Creates a listener for the downloaded appcast.
    init(data: Data) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        let header = "HTTP/1.1 200 OK\r\nContent-Type: application/rss+xml\r\nContent-Length: \(data.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        response = Data(header.utf8) + data
    }

    /// Starts listening and returns the endpoint after the system has assigned its port.
    func start() async throws -> URL {
        let endpointPath = path
        let responseData = response
        let connectionQueue = queue
        listener.newConnectionHandler = { connection in
            connection.start(queue: connectionQueue)
            connectionQueue.asyncAfter(deadline: .now() + 5) { connection.cancel() }
            Self.receiveRequest(on: connection, path: endpointPath, response: responseData)
        }

        return try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    self.listener.stateUpdateHandler = nil
                    if let port = self.listener.port,
                       let url = URL(string: "http://127.0.0.1:\(port.rawValue)\(endpointPath)") {
                        continuation.resume(returning: url)
                    } else {
                        continuation.resume(throwing: URLError(.badURL))
                    }
                case .failed(let error), .waiting(let error):
                    self.listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                case .cancelled:
                    self.listener.stateUpdateHandler = nil
                    continuation.resume(throwing: URLError(.cancelled))
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
    }

    /// Closes the endpoint when Sparkle finishes or the check fails.
    func stop() {
        listener.cancel()
    }

    /// Reads one bounded HTTP request and responds only to the expected feed path.
    private static func receiveRequest(
        on connection: NWConnection,
        path: String,
        response: Data,
        buffered: Data = Data()
    ) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, complete, error in
            guard error == nil, let data else {
                connection.cancel()
                return
            }
            let request = buffered + data
            guard request.count <= 8192 else {
                connection.cancel()
                return
            }
            let delimiter = Data("\r\n\r\n".utf8)
            guard request.range(of: delimiter) != nil else {
                if complete {
                    connection.cancel()
                } else {
                    receiveRequest(on: connection, path: path, response: response, buffered: request)
                }
                return
            }
            let target = String(decoding: request, as: UTF8.self)
                .components(separatedBy: "\r\n").first?.split(separator: " ") ?? []
            let matched = target.count == 3 && target[0] == "GET" &&
                (target[1] == path || target[1].hasPrefix(path + "?"))
            let body = matched ? response : Data("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
            connection.send(content: body, completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
