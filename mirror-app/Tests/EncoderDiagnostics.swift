import VideoToolbox
import XCTest

/// 一時的な調査用。原因が分かったら消す。
final class EncoderDiagnostics: XCTestCase {
    func testVariants() {
        let all: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_High_AutoLevel,
            kVTCompressionPropertyKey_AverageBitRate: 6_000_000,
        ]
        var notRealTime = all
        notRealTime[kVTCompressionPropertyKey_RealTime] = false
        var baseline = all
        baseline[kVTCompressionPropertyKey_ProfileLevel] = kVTProfileLevel_H264_Baseline_AutoLevel
        let variants: [(String, [CFString: Any])] = [
            ("all", all), ("notRealTime", notRealTime), ("baseline", baseline), ("defaults", [:])]
        for (name, options) in variants {
            for complete in [false, true] {
                let finished = DispatchSemaphore(value: 0)
                let lock = NSLock()
                var log: [String] = []
                func add(_ text: String) { lock.lock(); log.append(text); lock.unlock() }
                DispatchQueue(label: name).async {
                    var session: VTCompressionSession?
                    add("create=\(VTCompressionSessionCreate(allocator: nil, width: 640, height: 360, codecType: kCMVideoCodecType_H264, encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &session))")
                    guard let session else { finished.signal(); return }
                    for (key, value) in options {
                        let status = VTSessionSetProperty(session, key: key, value: value as CFTypeRef)
                        if status != noErr { add("\(key)=\(status)") }
                    }
                    for index in 0..<5 {
                        let time = CMTime(value: CMTimeValue(index), timescale: 30)
                        add("encode=\(VTCompressionSessionEncodeFrame(session, imageBuffer: makeScreen(width: 640, height: 360, luma: 90), presentationTimeStamp: time, duration: .invalid, frameProperties: nil, infoFlagsOut: nil) { status, _, sample in add("output\(index)=\(status),\(sample != nil)") })")
                        if complete { add("complete=\(VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: time))") }
                    }
                    Thread.sleep(forTimeInterval: 2)
                    finished.signal()
                }
                let result = finished.wait(timeout: .now() + 8)
                lock.lock()
                print("DIAG \(name) complete=\(complete) \(result): \(log.joined(separator: " "))")
                lock.unlock()
            }
        }
    }
}
