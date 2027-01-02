import Foundation
import Network

/// アプリ本体 → 画面収録の拡張機能へ、映す相手を渡す。
///
/// 通常はApp Groupを使うが、SideloadlyやAltStoreで入れるとグループIDが書き換わり
/// 動かないことがあるため、端末内だけの通信(127.0.0.1)で渡す。
enum Handoff {
    static let defaultPort: UInt16 = 47811

    final class Server {
        private let queue = DispatchQueue(label: "handoff.server")
        private var listener: NWListener?
        private let payload: Data

        init(target: MirrorTarget) throws { payload = try JSONEncoder().encode(target) }

        func start(port: UInt16 = Handoff.defaultPort) throws {
            stop()
            let parameters = NWParameters.tcp
            parameters.allowLocalEndpointReuse = true
            parameters.requiredLocalEndpoint = .hostPort(
                host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!)
            let listener = try NWListener(using: parameters)
            listener.newConnectionHandler = { [payload, queue] connection in
                connection.start(queue: queue)
                connection.send(content: payload, contentContext: .finalMessage,
                                isComplete: true, completion: .contentProcessed { _ in
                    queue.asyncAfter(deadline: .now() + 1) { connection.cancel() }
                })
            }
            listener.start(queue: queue)
            self.listener = listener
        }

        func stop() {
            listener?.cancel()
            listener = nil
        }

        deinit { listener?.cancel() }
    }

    /// 2秒以内に受け取れなければnil。
    static func fetch(port: UInt16 = defaultPort, completion: @escaping (MirrorTarget?) -> Void) {
        let queue = DispatchQueue(label: "handoff.client")
        let connection = NWConnection(
            host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!, using: .tcp)
        var received = Data()
        var finished = false

        func finish(_ target: MirrorTarget?) {
            guard !finished else { return }
            finished = true
            connection.stateUpdateHandler = nil
            connection.cancel()
            completion(target)
        }
        func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, done, error in
                if let data { received.append(data) }
                if let target = try? JSONDecoder().decode(MirrorTarget.self, from: received) {
                    finish(target)
                } else if done || error != nil || received.count > 4096 {
                    finish(nil)
                } else {
                    receive()
                }
            }
        }
        connection.stateUpdateHandler = { state in
            switch state {
            case .ready: receive()
            case .failed, .waiting: finish(nil)
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 2) { finish(nil) }
    }
}
