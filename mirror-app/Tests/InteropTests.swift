import CoreMedia
import Network
import XCTest
@testable import MiseruMirror

/// Windows版と実際につなぐテスト。windows/test/interop.js から起動されたときだけ動く。
final class InteropTests: XCTestCase {
    private func setting(_ name: String) throws -> String {
        guard let value = ProcessInfo.processInfo.environment[name] else {
            throw XCTSkip("windows/test/interop.js から実行する")
        }
        return value
    }

    /// 静止画を1枚だけ送り、Windows版が内容を確かめて「終了」を押すまで待つ。
    func testSendToWindows() throws {
        let port = UInt16(try setting("INTEROP_PORT"))!
        let sender = MirrorSender(
            endpoint: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!),
            code: try setting("INTEROP_CODE"))
        let ended = expectation(description: "Windows版が正しく表示して終了")
        sender.onEnded = { _ in ended.fulfill() }
        sender.push(makeScreen(width: 640, height: 360, luma: 255, 0, 0, 0), orientation: 6)
        sender.start()
        wait(for: [ended], timeout: 60)
    }

    func testReceiveFromWindows() throws {
        let port = UInt16(try setting("INTEROP_IOS_PORT"))!
        let server = ReceiverServer(code: try setting("INTEROP_CODE"), serviceName: nil, port: port)
        let arrived = expectation(description: "frame")
        arrived.assertForOverFulfill = false
        var received: CMSampleBuffer?
        server.onFrame = { sample, _ in
            if received == nil {
                print("受信: 最初の1枚が届いた")
                received = sample
            }
            arrived.fulfill()
        }
        server.start()
        defer { server.stop() }
        wait(for: [arrived], timeout: 60)
        defer { print("受信: 復号が終わった") }
        let values = lumaValues(of: try XCTUnwrap(received), at: [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75)])
        XCTAssertEqual(values.count, 3)
        XCTAssertGreaterThan(values[0], 200)
        XCTAssertLessThan(values[1], 50)
        XCTAssertLessThan(values[2], 50)
    }
}
