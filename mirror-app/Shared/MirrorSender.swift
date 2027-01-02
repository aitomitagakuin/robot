import CoreVideo
import Foundation
import Network

/// 画面を受信側へ送る。拡張機能はメモリ上限が約50MBなので、画像は最新の1枚しか持たない。
final class MirrorSender {
    /// 受信側がまだ受け取っていないフレームの上限。回線が遅いときは
    /// 溜め込まずに途中の画面を飛ばし、遅延が増えないようにする。
    private static let maxInFlight = 6

    /// 共有が続けられなくなったとき、利用者向けの理由つきで1回だけ呼ばれる。
    var onEnded: ((String) -> Void)?

    private let queue = DispatchQueue(label: "mirror.sender")
    private let endpoint: NWEndpoint
    private let code: String
    private let retryWindow: TimeInterval
    private let encoder = VideoEncoder()

    private var connection: NWConnection?
    private var parser = MessageParser()
    private var isReady = false
    private var ended = false
    private var deadline = Date.distantFuture

    private var latest: (buffer: CVPixelBuffer, orientation: UInt8)?
    private var hasUnsentChange = false
    private var needsKeyframe = true
    private var inFlight = 0
    private var encodeFailures = 0

    init(endpoint: NWEndpoint, code: String, retryWindow: TimeInterval = 20) {
        self.endpoint = endpoint
        self.code = code
        self.retryWindow = retryWindow
    }

    func start() {
        queue.async {
            self.deadline = Date().addingTimeInterval(self.retryWindow)
            self.connect()
        }
    }

    func stop() {
        queue.sync { shutDown() }
    }

    func push(_ buffer: CVPixelBuffer, orientation: UInt8) {
        queue.sync {
            guard !ended else { return }
            latest = (buffer, orientation)
            hasUnsentChange = true
            pump()
        }
    }

    // MARK: - 以下はすべてqueue上で動く

    private func connect() {
        guard !ended else { return }
        let connection = NWConnection(to: endpoint, using: Pairing.parameters(code: code))
        self.connection = connection
        parser = MessageParser()
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection, connection === self.connection else { return }
            switch state {
            case .ready:
                self.isReady = true
                self.inFlight = 0
                self.resendWithKeyframe()
                self.receive(on: connection)
            case .failed, .waiting:
                self.lost(connection)
            default:
                break
            }
        }
        connection.start(queue: queue)
        // 相手が見つからないまま待ち続けないための保険
        queue.asyncAfter(deadline: .now() + 10) { [weak self, weak connection] in
            guard let self, let connection, connection === self.connection, !self.isReady else { return }
            self.lost(connection)
        }
    }

    private func lost(_ connection: NWConnection) {
        guard connection === self.connection, !ended else { return }
        if isReady { deadline = Date().addingTimeInterval(retryWindow) }
        isReady = false
        self.connection = nil
        connection.cancel()
        if Date() >= deadline {
            end("映す先との接続が切れました。相手の「みせるミラー」が開いているか確認してください。")
        } else {
            queue.asyncAfter(deadline: .now() + 1) { [weak self] in self?.connect() }
        }
    }

    private func receive(on connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, done, error in
            guard let self, connection === self.connection else { return }
            do {
                for message in try self.parser.append(data ?? Data()) { self.handle(message) }
            } catch {
                return self.lost(connection)
            }
            if done || error != nil {
                self.lost(connection)
            } else if !self.ended {
                self.receive(on: connection)
            }
        }
    }

    private func handle(_ message: Message) {
        switch message.type {
        case .ack:
            inFlight = max(0, inFlight - 1)
            pump()
        case .stop:
            end("映す先で共有が終了されました。")
        case .requestKeyframe:
            resendWithKeyframe()
        case .frame:
            break
        }
    }

    /// 画面に動きがないとReplayKitから次の画像が来ないので、手元の最新画像を送り直す。
    private func resendWithKeyframe() {
        needsKeyframe = true
        hasUnsentChange = latest != nil
        pump()
    }

    private func pump() {
        guard isReady, hasUnsentChange, inFlight < Self.maxInFlight,
              let latest, let connection else { return }
        hasUnsentChange = false
        inFlight += 1
        let forceKeyframe = needsKeyframe
        needsKeyframe = false
        encoder.encode(latest.buffer, orientation: latest.orientation,
                       forceKeyframe: forceKeyframe) { [weak self] result in
            self?.queue.async {
                guard let self, connection === self.connection else { return }
                guard case .success(let frame) = result else {
                    self.inFlight = max(0, self.inFlight - 1)
                    return self.retryEncoding()
                }
                self.encodeFailures = 0
                connection.send(content: Message(type: .frame, body: frame.encoded()).encoded(),
                                completion: .contentProcessed { _ in })
            }
        }
    }

    /// 静止した画面では次の画像が来ないので、失敗したら自分で送り直す。
    private func retryEncoding() {
        encodeFailures += 1
        guard encodeFailures < 10 else {
            return end("画面を送れる形に変換できませんでした。もう一度始めてください。")
        }
        encoder.invalidate()
        queue.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.resendWithKeyframe() }
    }

    private func end(_ reason: String) {
        guard !ended else { return }
        shutDown()
        onEnded?(reason)
    }

    private func shutDown() {
        ended = true
        isReady = false
        connection?.cancel()
        connection = nil
        latest = nil
        encoder.invalidate()
    }
}

/// 画面共有を始める前に、コードが正しいかを確かめる。
enum PairingCheck {
    static func run(endpoint: NWEndpoint, code: String, timeout: TimeInterval = 8,
                    completion: @escaping (Bool) -> Void) {
        let queue = DispatchQueue(label: "mirror.check")
        let connection = NWConnection(to: endpoint, using: Pairing.parameters(code: code))
        var finished = false
        func finish(_ ok: Bool) {
            guard !finished else { return }
            finished = true
            connection.stateUpdateHandler = nil
            connection.cancel()
            DispatchQueue.main.async { completion(ok) }
        }
        connection.stateUpdateHandler = { state in
            switch state {
            case .ready: finish(true)
            case .failed, .waiting: finish(false)
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + timeout) { finish(false) }
    }
}
