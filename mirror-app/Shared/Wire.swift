import Foundation

/// 通信形式: [長さ 4バイト(BE)] [種類 1バイト] [本体]。長さは「種類+本体」のバイト数。
enum MessageType: UInt8 {
    case frame = 1           // 送信側 → 受信側
    case ack = 2             // 受信側 → 送信側: 1フレーム受け取った
    case stop = 3            // 受信側 → 送信側: 共有を終了して
    case requestKeyframe = 4 // 受信側 → 送信側
}

struct Message: Equatable {
    let type: MessageType
    var body = Data()

    func encoded() -> Data {
        var out = Data(capacity: body.count + 5)
        out.appendBE(UInt32(body.count + 1))
        out.append(type.rawValue)
        out.append(body)
        return out
    }
}

enum WireError: Error { case malformed }

/// TCPで届いた細切れのデータからメッセージを組み立てる。
struct MessageParser {
    static let maxLength = 8 * 1024 * 1024
    private var buffer = Data()

    mutating func append(_ data: Data) throws -> [Message] {
        buffer.append(data)
        var messages: [Message] = []
        var reader = ByteReader(buffer)
        var consumed = 0
        while let length = reader.uint32() {
            guard length >= 1, length <= Self.maxLength else { throw WireError.malformed }
            guard let payload = reader.bytes(Int(length)) else { break }
            guard let type = MessageType(rawValue: payload[payload.startIndex]) else {
                throw WireError.malformed
            }
            messages.append(Message(type: type, body: Data(payload.dropFirst())))
            consumed += 4 + Int(length)
        }
        if consumed > 0 { buffer = Data(buffer.dropFirst(consumed)) }
        return messages
    }
}

/// H.264の1フレーム。キーフレームだけがparameterSets(SPS/PPS)を持つ。
struct EncodedFrame: Equatable {
    var orientation: UInt8      // CGImagePropertyOrientation の値
    var parameterSets: [Data]
    var data: Data              // 4バイト長つき(AVCC)のNALユニット列

    var isKeyframe: Bool { !parameterSets.isEmpty }

    func encoded() -> Data {
        var out = Data(capacity: data.count + 128)
        out.append(orientation)
        out.append(UInt8(parameterSets.count))
        for set in parameterSets {
            out.appendBE(UInt16(set.count))
            out.append(set)
        }
        out.append(data)
        return out
    }

    init(orientation: UInt8, parameterSets: [Data], data: Data) {
        self.orientation = orientation
        self.parameterSets = parameterSets
        self.data = data
    }

    init(decoding body: Data) throws {
        var reader = ByteReader(body)
        guard let orientation = reader.uint8(), let count = reader.uint8() else {
            throw WireError.malformed
        }
        var sets: [Data] = []
        for _ in 0..<count {
            guard let length = reader.uint16(), length > 0,
                  let set = reader.bytes(Int(length)) else { throw WireError.malformed }
            sets.append(Data(set))
        }
        let rest = Data(reader.rest)
        guard !rest.isEmpty else { throw WireError.malformed }
        self.init(orientation: orientation, parameterSets: sets, data: rest)
    }
}

private struct ByteReader {
    private(set) var rest: Data
    init(_ data: Data) { rest = data }

    mutating func bytes(_ count: Int) -> Data? {
        guard rest.count >= count else { return nil }
        defer { rest = rest.dropFirst(count) }
        return rest.prefix(count)
    }
    mutating func uint8() -> UInt8? { bytes(1)?.first }
    mutating func uint16() -> UInt16? { bytes(2)?.reduce(0) { $0 << 8 | UInt16($1) } }
    mutating func uint32() -> UInt32? { bytes(4)?.reduce(0) { $0 << 8 | UInt32($1) } }
}

private extension Data {
    mutating func appendBE<T: FixedWidthInteger>(_ value: T) {
        Swift.withUnsafeBytes(of: value.bigEndian) { append(contentsOf: $0) }
    }
}
