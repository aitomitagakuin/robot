import CoreMedia
import Network
import VideoToolbox
import XCTest
@testable import MiseruMirror

final class WireTests: XCTestCase {
    func testParserReassemblesBytewiseInput() throws {
        let messages = [Message(type: .frame, body: Data([1, 2, 3])), Message(type: .ack),
                        Message(type: .stop)]
        var parser = MessageParser()
        var result: [Message] = []
        for byte in messages.reduce(Data(), { $0 + $1.encoded() }) {
            result += try parser.append(Data([byte]))
        }
        XCTAssertEqual(result, messages)
    }

    func testParserRejectsBadInput() {
        for bytes: [UInt8] in [[0xFF, 0xFF, 0xFF, 0xFF], [0, 0, 0, 0], [0, 0, 0, 1, 99]] {
            var parser = MessageParser()
            XCTAssertThrowsError(try parser.append(Data(bytes)))
        }
    }

    func testFrameRoundTripAndTruncation() throws {
        let frame = EncodedFrame(orientation: 6, parameterSets: [Data([1, 2]), Data([3])],
                                 data: Data([9, 8, 7]))
        XCTAssertEqual(try EncodedFrame(decoding: frame.encoded()), frame)
        for length in 0..<(frame.encoded().count - 2) {
            XCTAssertThrowsError(try EncodedFrame(decoding: frame.encoded().prefix(length)))
        }
    }
}

final class MirrorTests: XCTestCase {
    private func startServer(code: String) -> (ReceiverServer, NWEndpoint) {
        let server = ReceiverServer(code: code, serviceName: nil, port: 0)
        let ready = expectation(description: "listening")
        var port: UInt16 = 0
        server.onStatus = {
            if case .waiting(let value) = $0 { port = value; ready.fulfill() }
        }
        server.start()
        wait(for: [ready], timeout: 10)
        server.onStatus = nil
        return (server, .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!))
    }

    /// 通信を挟まず、圧縮と組み立てだけを確かめる。
    func testCodecAlone() throws {
        let encoder = VideoEncoder()
        var results: [Result<EncodedFrame, CodecError>] = []
        for _ in 0..<3 {
            let done = expectation(description: "encoded")
            encoder.encode(makeScreen(width: 640, height: 360, luma: 200), orientation: 1,
                           forceKeyframe: true) { result in
                DispatchQueue.main.async { results.append(result); done.fulfill() }
            }
            if XCTWaiter().wait(for: [done], timeout: 5) != .completed { XCTFail("圧縮の結果が返らない") }
        }
        XCTAssertEqual(results.count, 3)
        for result in results {
            let frame = try result.get()
            XCTAssertEqual(frame.parameterSets.count, 2)
            var builder = SampleBufferBuilder()
            XCTAssertNotNil(builder.build(frame))
        }
    }

    /// 圧縮 → 暗号化通信 → 受信 → 復号まで通し、縮小・向き・明るさが保たれることを確かめる。
    /// 1枚しか送らないので「画面が静止していても最初の1枚が届く」ことの確認にもなる。
    func testSingleStaticScreenArrivesAndDecodes() throws {
        let (server, endpoint) = startServer(code: "123456")
        defer { server.stop() }
        let arrived = expectation(description: "frame")
        arrived.assertForOverFulfill = false
        var received: (CMSampleBuffer, UInt8)?
        server.onFrame = { received = ($0, $1); arrived.fulfill() }

        let sender = MirrorSender(endpoint: endpoint, code: "123456")
        sender.push(makeScreen(width: 1178, height: 2556, luma: 200), orientation: 6)
        sender.start()
        defer { sender.stop() }
        wait(for: [arrived], timeout: 20)

        let (sample, orientation) = try XCTUnwrap(received)
        XCTAssertEqual(orientation, 6)
        let format = try XCTUnwrap(CMSampleBufferGetFormatDescription(sample))
        let size = CMVideoFormatDescriptionGetDimensions(format)
        XCTAssertEqual(size.height, 1920)
        XCTAssertEqual(size.width, 884)

        let luma = lumaValues(of: sample, at: [(0.5, 0.5)]).first
        XCTAssertEqual(Double(try XCTUnwrap(luma)), 200, accuracy: 8)
    }

    /// ackが戻り続け、上限枚数を超えても流れ続けること。
    func testContinuousStreamKeepsFlowing() {
        let (server, endpoint) = startServer(code: "123456")
        defer { server.stop() }
        let many = expectation(description: "30 frames")
        many.expectedFulfillmentCount = 30
        many.assertForOverFulfill = false
        server.onFrame = { _, _ in many.fulfill() }
        let sender = MirrorSender(endpoint: endpoint, code: "123456")
        sender.start()
        var luma: UInt8 = 0
        let timer = Timer.scheduledTimer(withTimeInterval: 0.033, repeats: true) { _ in
            luma &+= 5
            sender.push(makeScreen(width: 640, height: 360, luma: luma), orientation: 1)
        }
        wait(for: [many], timeout: 30)
        timer.invalidate()
        sender.stop()
    }

    func testPairingCheckAcceptsOnlyCorrectCode() {
        let (server, endpoint) = startServer(code: "123456")
        defer { server.stop() }
        for (code, expected) in [("123456", true), ("654321", false)] {
            let done = expectation(description: code)
            PairingCheck.run(endpoint: endpoint, code: code) {
                XCTAssertEqual($0, expected, code)
                done.fulfill()
            }
            wait(for: [done], timeout: 15)
        }
    }

    /// 2人目が始めたら切り替わり、1人目は再接続せずに終わること。
    func testNewSenderReplacesPreviousOne() {
        let (server, endpoint) = startServer(code: "123456")
        defer { server.stop() }
        let first = MirrorSender(endpoint: endpoint, code: "123456")
        let second = MirrorSender(endpoint: endpoint, code: "123456")
        defer { second.stop() }
        let firstShown = expectation(description: "first shown")
        let secondShown = expectation(description: "second shown")
        let firstEnded = expectation(description: "first ended")
        firstShown.assertForOverFulfill = false
        secondShown.assertForOverFulfill = false
        server.onFrame = { _, orientation in
            (orientation == 1 ? firstShown : secondShown).fulfill()
        }
        first.onEnded = { _ in firstEnded.fulfill() }
        second.onEnded = { _ in XCTFail("second sender must stay connected") }

        first.push(makeScreen(width: 640, height: 360, luma: 50), orientation: 1)
        first.start()
        wait(for: [firstShown], timeout: 15)
        second.push(makeScreen(width: 640, height: 360, luma: 90), orientation: 3)
        second.start()
        wait(for: [secondShown, firstEnded], timeout: 15)
    }

    func testSenderGivesUpWhenReceiverIsGone() {
        let (server, endpoint) = startServer(code: "123456")
        let shown = expectation(description: "shown")
        shown.assertForOverFulfill = false
        server.onFrame = { _, _ in shown.fulfill() }
        let sender = MirrorSender(endpoint: endpoint, code: "123456", retryWindow: 2)
        let ended = expectation(description: "ended")
        sender.onEnded = { _ in ended.fulfill() }
        sender.push(makeScreen(width: 640, height: 360, luma: 50), orientation: 1)
        sender.start()
        wait(for: [shown], timeout: 15)
        server.stop()
        wait(for: [ended], timeout: 20)
    }

    func testHandoffDeliversTargetAndFailsWithoutApp() throws {
        let port: UInt16 = 47899
        let target = MirrorTarget(name: "教室のiPad", domain: "local.", code: "012345")
        let server = try Handoff.Server(target: target)
        try server.start(port: port)
        Thread.sleep(forTimeInterval: 0.5)
        for expected in [target, nil] {
            let done = expectation(description: "fetch")
            Handoff.fetch(port: port) {
                XCTAssertEqual($0, expected)
                done.fulfill()
            }
            wait(for: [done], timeout: 5)
            server.stop()
            Thread.sleep(forTimeInterval: 0.5)
        }
    }

    func testEmbeddedBroadcastExtensionIsConfigured() throws {
        let folder = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let appex = try XCTUnwrap(Bundle(url: folder.appendingPathComponent("MirrorBroadcast.appex")))
        let info = try XCTUnwrap(appex.infoDictionary?["NSExtension"] as? [String: Any])
        XCTAssertEqual(info["NSExtensionPrincipalClass"] as? String, "MirrorBroadcast.SampleHandler")
        XCTAssertEqual(info["NSExtensionPointIdentifier"] as? String,
                       "com.apple.broadcast-services-upload")
    }

    func testParseAddress() {
        XCTAssertEqual(MirrorTarget.parseAddress(" 192.168.1.5 ")?.port, Pairing.defaultPort)
        XCTAssertEqual(MirrorTarget.parseAddress("１０.0.0.2:5000")?.host, "10.0.0.2")
        XCTAssertNil(MirrorTarget.parseAddress("192.168.1"))
        XCTAssertNil(MirrorTarget.parseAddress("10.0.0.2:99999"))
    }

    func testOrientationTurns() {
        XCTAssertEqual([1, 6, 3, 8].map { MirrorVideoUIView.quarterTurns(for: $0) }, [0, 1, 2, 3])
    }
}
