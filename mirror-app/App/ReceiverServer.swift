import CoreMedia
import Foundation
import Network

/// 画面を受け取る側。コールバックはすべてメインスレッドで呼ばれる。
final class ReceiverServer {
    enum Status: Equatable {
        case starting
        case waiting(port: UInt16)
        case showing
        case failed
    }

    var onStatus: ((Status) -> Void)?
    var onFrame: ((CMSampleBuffer, UInt8) -> Void)?

    private final class Peer {
        let connection: NWConnection
        var parser = MessageParser()
        var builder = SampleBufferBuilder()
        init(_ connection: NWConnection) { self.connection = connection }
    }

    private let queue = DispatchQueue(label: "mirror.receiver")
    private let code: String
    private let serviceName: String?
    private var listener: NWListener?
    private var port: NWEndpoint.Port
    private var peers: [ObjectIdentifier: Peer] = [:]
    private var active: Peer?

    /// serviceNameがnilなら、近くの端末に公開しない(テスト用)。
    init(code: String, serviceName: String?, port: UInt16 = Pairing.defaultPort) {
        self.code = code
        self.serviceName = serviceName
        self.port = NWEndpoint.Port(rawValue: port) ?? .any
    }

    func start() {
        queue.async { self.listen() }
    }

    func stop() {
        queue.async {
            self.listener?.cancel()
            self.listener = nil
            self.peers.values.forEach { $0.connection.cancel() }
            self.peers = [:]
            self.active = nil
        }
    }

    /// 今映している相手の共有を終わらせる。
    func disconnectActive() {
        queue.async {
            guard let active = self.active else { return }
            self.dismiss(active)
            self.active = nil
            self.reportWaiting()
        }
    }

    func requestKeyframe() {
        queue.async { self.active.map { self.send(.requestKeyframe, to: $0) } }
    }

    private func listen() {
        guard listener == nil else { return }
        report(.starting)
        let parameters = Pairing.parameters(code: code)
        parameters.allowLocalEndpointReuse = true
        guard let listener = try? NWListener(using: parameters, on: port) else {
            return report(.failed)
        }
        if let serviceName {
            listener.service = .init(name: serviceName, type: Pairing.serviceType)
        }
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self, let listener, listener === self.listener else { return }
            switch state {
            case .ready: self.reportWaiting()
            case .failed:
                listener.cancel()
                self.listener = nil
                if self.port == .any {
                    self.report(.failed)
                } else {
                    self.port = .any // 決まったポートが使えないとき
                    self.listen()
                }
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        self.listener = listener
        listener.start(queue: queue)
    }

    private func accept(_ connection: NWConnection) {
        let peer = Peer(connection)
        peers[ObjectIdentifier(peer)] = peer
        connection.stateUpdateHandler = { [weak self, weak peer] state in
            guard let self, let peer else { return }
            switch state {
            case .ready: self.receive(from: peer)
            case .failed, .waiting: self.drop(peer)
            default: break
            }
        }
        connection.start(queue: queue)
    }

    private func receive(from peer: Peer) {
        peer.connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) {
            [weak self, weak peer] data, _, done, error in
            guard let self, let peer, self.peers[ObjectIdentifier(peer)] != nil else { return }
            do {
                for message in try peer.parser.append(data ?? Data()) where message.type == .frame {
                    try self.show(EncodedFrame(decoding: message.body), from: peer)
                }
            } catch {
                return self.drop(peer)
            }
            if done || error != nil { self.drop(peer) } else { self.receive(from: peer) }
        }
    }

    private func show(_ frame: EncodedFrame, from peer: Peer) {
        guard peers[ObjectIdentifier(peer)] != nil else { return }
        send(.ack, to: peer)
        guard let sample = peer.builder.build(frame) else {
            return send(.requestKeyframe, to: peer)
        }
        if active !== peer {
            // 後から始めた人に切り替える
            if let previous = active { dismiss(previous) }
            active = peer
            report(.showing)
        }
        DispatchQueue.main.async { self.onFrame?(sample, frame.orientation) }
    }

    /// 「終了」を伝えてから切る。単に切ると、送信側が再接続してきてしまう。
    private func dismiss(_ peer: Peer) {
        peers[ObjectIdentifier(peer)] = nil
        let connection = peer.connection
        connection.send(content: Message(type: .stop).encoded(),
                        completion: .contentProcessed { _ in })
        queue.asyncAfter(deadline: .now() + 1) { connection.cancel() }
    }

    private func drop(_ peer: Peer) {
        peer.connection.cancel()
        guard peers.removeValue(forKey: ObjectIdentifier(peer)) != nil else { return }
        if active === peer {
            active = nil
            reportWaiting()
        }
    }

    private func send(_ type: MessageType, to peer: Peer) {
        peer.connection.send(content: Message(type: type).encoded(),
                             completion: .contentProcessed { _ in })
    }

    private func reportWaiting() {
        guard active == nil, let port = listener?.port?.rawValue else { return }
        report(.waiting(port: port))
    }

    private func report(_ status: Status) {
        DispatchQueue.main.async { self.onStatus?(status) }
    }
}
