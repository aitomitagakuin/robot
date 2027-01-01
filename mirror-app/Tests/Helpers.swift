import CoreMedia
import VideoToolbox

/// lumasは [全面] または [左上, 右上, 左下, 右下] の明るさ。
func makeScreen(width: Int, height: Int, luma: UInt8...) -> CVPixelBuffer {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
                        [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
    guard let buffer else { fatalError("no pixel buffer") }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    let rowBytes = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
    let pixels = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)!
    for row in 0..<height {
        for half in 0..<2 {
            let value = luma.count == 1 ? luma[0] : luma[(row < height / 2 ? 0 : 2) + half]
            memset(pixels + row * rowBytes + half * width / 2, Int32(value), width / 2)
        }
    }
    memset(CVPixelBufferGetBaseAddressOfPlane(buffer, 1), 128,
           CVPixelBufferGetBytesPerRowOfPlane(buffer, 1) * CVPixelBufferGetHeightOfPlane(buffer, 1))
    return buffer
}

/// 1枚のキーフレームを復号し、指定した位置(0〜1)の明るさを返す。失敗したら空。
func lumaValues(of sample: CMSampleBuffer, at points: [(Double, Double)]) -> [Int] {
    guard let format = CMSampleBufferGetFormatDescription(sample) else { return [] }
    var session: VTDecompressionSession?
    VTDecompressionSessionCreate(
        allocator: nil, formatDescription: format, decoderSpecification: nil,
        imageBufferAttributes: [kCVPixelBufferPixelFormatTypeKey:
            kCVPixelFormatType_420YpCbCr8BiPlanarFullRange] as CFDictionary,
        outputCallback: nil, decompressionSessionOut: &session)
    guard let session else { return [] }
    defer { VTDecompressionSessionInvalidate(session) }
    var values: [Int] = []
    VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { _, _, image, _, _ in
        guard let image else { return }
        CVPixelBufferLockBaseAddress(image, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let pixels = CVPixelBufferGetBaseAddressOfPlane(image, 0) else { return }
        let rowBytes = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
        values = points.map { x, y in
            let row = Int(Double(CVPixelBufferGetHeight(image)) * y)
            let column = Int(Double(CVPixelBufferGetWidth(image)) * x)
            return Int(pixels.load(fromByteOffset: row * rowBytes + column, as: UInt8.self))
        }
    }
    VTDecompressionSessionWaitForAsynchronousFrames(session)
    return values
}
