import CoreMedia
import Foundation
import VideoToolbox

struct CodecError: Error, CustomStringConvertible {
    let step: String
    let status: OSStatus
    var description: String { "\(step): \(status)" }
}

/// 画面の画像をH.264に圧縮する。1つのキューから呼ぶこと。
final class VideoEncoder {
    static let maxLongSide = 1920
    static let bitRate = 6_000_000

    private var session: VTCompressionSession?
    private var sourceSize = (width: 0, height: 0)

    /// completionは別スレッドで必ず1回呼ばれる。
    func encode(_ pixelBuffer: CVPixelBuffer, orientation: UInt8, forceKeyframe: Bool,
                completion: @escaping (Result<EncodedFrame, CodecError>) -> Void) {
        let size = (width: CVPixelBufferGetWidth(pixelBuffer),
                    height: CVPixelBufferGetHeight(pixelBuffer))
        if session == nil || size != sourceSize {
            let status = makeSession(size)
            if status != noErr { return completion(.failure(CodecError(step: "create", status: status))) }
        }
        guard let session else { return }

        let properties = forceKeyframe
            ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        let time = CMClockGetTime(CMClockGetHostTimeClock())
        let status = VTCompressionSessionEncodeFrame(
            session, imageBuffer: pixelBuffer,
            presentationTimeStamp: time,
            duration: .invalid, frameProperties: properties, infoFlagsOut: nil
        ) { status, _, sample in
            guard status == noErr, let sample else {
                return completion(.failure(CodecError(step: "output", status: status)))
            }
            guard let frame = EncodedFrame(sample: sample, orientation: orientation) else {
                return completion(.failure(CodecError(step: "read", status: -1)))
            }
            completion(.success(frame))
        }
        if status != noErr {
            invalidate() // 次のフレームで作り直す
            completion(.failure(CodecError(step: "encode", status: status)))
            return
        }
        // 圧縮器が次の画像を待って溜め込むことがある。静止した画面でもすぐ届くよう、毎回出し切らせる。
        VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: time)
    }

    func invalidate() {
        if let session { VTCompressionSessionInvalidate(session) }
        session = nil
    }

    deinit { invalidate() }

    private func makeSession(_ size: (width: Int, height: Int)) -> OSStatus {
        invalidate()
        sourceSize = size
        let scale = min(1, Double(Self.maxLongSide) / Double(max(size.width, size.height)))
        func even(_ value: Int) -> Int32 { Int32(max(2, Int(Double(value) * scale) / 2 * 2)) }

        var created: VTCompressionSession?
        let status = VTCompressionSessionCreate(
            allocator: nil, width: even(size.width), height: even(size.height),
            codecType: kCMVideoCodecType_H264, encoderSpecification: nil,
            imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: nil, refcon: nil, compressionSessionOut: &created)
        guard status == noErr, let created else { return status }

        let options: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_High_AutoLevel,
            kVTCompressionPropertyKey_AverageBitRate: Self.bitRate,
            kVTCompressionPropertyKey_ExpectedFrameRate: 60,
            kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration: 5,
        ]
        for (key, value) in options {
            VTSessionSetProperty(created, key: key, value: value as CFTypeRef)
        }
        VTCompressionSessionPrepareToEncodeFrames(created)
        session = created
        return noErr
    }
}

private extension EncodedFrame {
    init?(sample: CMSampleBuffer, orientation: UInt8) {
        guard let block = CMSampleBufferGetDataBuffer(sample),
              let format = CMSampleBufferGetFormatDescription(sample) else { return nil }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0 else { return nil }
        var data = Data(count: length)
        let status = data.withUnsafeMutableBytes {
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length,
                                       destination: $0.baseAddress!)
        }
        guard status == noErr else { return nil }

        let attachments = CMSampleBufferGetSampleAttachmentsArray(
            sample, createIfNecessary: false) as? [[CFString: Any]]
        let isKeyframe = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        var sets: [Data] = []
        if isKeyframe {
            var count = 0
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                format, parameterSetIndex: 0, parameterSetPointerOut: nil,
                parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            for index in 0..<count {
                var pointer: UnsafePointer<UInt8>?
                var size = 0
                guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
                    parameterSetSizeOut: &size, parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil) == noErr, let pointer else { return nil }
                sets.append(Data(bytes: pointer, count: size))
            }
            guard !sets.isEmpty else { return nil }
        }
        self.init(orientation: orientation, parameterSets: sets, data: data)
    }
}

/// 受け取ったフレームを、表示用のCMSampleBufferに組み立てる。
struct SampleBufferBuilder {
    private var format: CMVideoFormatDescription?

    /// まだキーフレームが届いていなければnil。
    mutating func build(_ frame: EncodedFrame) -> CMSampleBuffer? {
        if frame.isKeyframe { format = Self.makeFormat(frame.parameterSets) }
        guard let format else { return nil }

        var block: CMBlockBuffer?
        let length = frame.data.count
        guard CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: length, blockAllocator: nil,
            customBlockSource: nil, offsetToData: 0, dataLength: length,
            flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr,
            let block else { return nil }
        guard frame.data.withUnsafeBytes({
            CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block,
                                          offsetIntoDestination: 0, dataLength: length)
        }) == noErr else { return nil }

        var timing = CMSampleTimingInfo(
            duration: .invalid,
            presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
            decodeTimeStamp: .invalid)
        var size = length
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReady(
            allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1,
            sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1,
            sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample else { return nil }

        if let array = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true),
           CFArrayGetCount(array) > 0 {
            let attachments = unsafeBitCast(CFArrayGetValueAtIndex(array, 0),
                                            to: CFMutableDictionary.self)
            func set(_ key: CFString, _ value: CFBoolean) {
                CFDictionarySetValue(attachments, Unmanaged.passUnretained(key).toOpaque(),
                                     Unmanaged.passUnretained(value).toOpaque())
            }
            set(kCMSampleAttachmentKey_DisplayImmediately, kCFBooleanTrue)
            if !frame.isKeyframe { set(kCMSampleAttachmentKey_NotSync, kCFBooleanTrue) }
        }
        return sample
    }

    private static func makeFormat(_ sets: [Data]) -> CMVideoFormatDescription? {
        let sizes = sets.map(\.count)
        let joined = sets.flatMap { [UInt8]($0) }
        var format: CMVideoFormatDescription?
        let status = joined.withUnsafeBufferPointer { buffer -> OSStatus in
            var offset = 0
            let pointers = sizes.map { size -> UnsafePointer<UInt8> in
                defer { offset += size }
                return buffer.baseAddress! + offset
            }
            return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: nil, parameterSetCount: sets.count, parameterSetPointers: pointers,
                parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &format)
        }
        return status == noErr ? format : nil
    }
}
