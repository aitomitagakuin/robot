import AVFoundation
import SwiftUI

/// 届いた画面を、向きを直して表示する。
final class MirrorVideoUIView: UIView {
    private let videoLayer = AVSampleBufferDisplayLayer()
    private var orientation: UInt8 = 1
    var onNeedsKeyframe: (() -> Void)?
    var extraQuarterTurns = 0 { didSet { setNeedsLayout() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        videoLayer.videoGravity = .resizeAspect
        layer.addSublayer(videoLayer)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    func show(_ sample: CMSampleBuffer, orientation: UInt8) {
        if orientation != self.orientation {
            self.orientation = orientation
            setNeedsLayout()
        }
        if videoLayer.status == .failed || videoLayer.requiresFlushToResumeDecoding {
            videoLayer.flush()
            onNeedsKeyframe?()
        }
        videoLayer.enqueue(sample)
    }

    func clear() { videoLayer.flushAndRemoveImage() }

    /// 正しい向きにするための、時計回り90度の回数。
    static func quarterTurns(for orientation: UInt8) -> Int {
        switch CGImagePropertyOrientation(rawValue: UInt32(orientation)) {
        case .right, .rightMirrored: return 1
        case .down, .downMirrored: return 2
        case .left, .leftMirrored: return 3
        default: return 0
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let turns = (Self.quarterTurns(for: orientation) + extraQuarterTurns) % 4
        let size = bounds.size
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        videoLayer.setAffineTransform(.identity)
        videoLayer.bounds = CGRect(origin: .zero, size: turns % 2 == 0
            ? size : CGSize(width: size.height, height: size.width))
        videoLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)
        videoLayer.setAffineTransform(CGAffineTransform(rotationAngle: CGFloat(turns) * .pi / 2))
        CATransaction.commit()
    }
}

struct MirrorVideoView: UIViewRepresentable {
    let view: MirrorVideoUIView
    func makeUIView(context: Context) -> MirrorVideoUIView { view }
    func updateUIView(_ uiView: MirrorVideoUIView, context: Context) {}
}
