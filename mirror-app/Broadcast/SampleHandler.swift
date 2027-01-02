import CoreMedia
import ImageIO
import ReplayKit

/// iOSの「画面のブロードキャスト」から画面を受け取り、受信側へ送る。
final class SampleHandler: RPBroadcastSampleHandler {
    private let lock = NSLock()
    private var sender: MirrorSender?
    private var finished = false

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        Handoff.fetch { [weak self] target in
            guard let self else { return }
            guard let target else {
                return self.fail("先に「みせるミラー」を開いて映す先を選び、アプリの中のボタンから始めてください。")
            }
            let sender = MirrorSender(endpoint: target.endpoint, code: target.code)
            sender.onEnded = { [weak self] in self?.fail($0) }
            self.lock.lock()
            let cancelled = self.finished
            if !cancelled { self.sender = sender }
            self.lock.unlock()
            if !cancelled { sender.start() }
        }
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer,
                                      with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video,
              let image = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let value = CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString,
                                    attachmentModeOut: nil) as? NSNumber
        currentSender()?.push(image, orientation: value?.uint8Value ?? 1)
    }

    override func broadcastFinished() {
        lock.lock()
        finished = true
        let sender = self.sender
        self.sender = nil
        lock.unlock()
        sender?.stop()
    }

    private func currentSender() -> MirrorSender? {
        lock.lock()
        defer { lock.unlock() }
        return sender
    }

    private func fail(_ reason: String) {
        finishBroadcastWithError(NSError(domain: "MiseruMirror", code: 1, userInfo: [
            NSLocalizedDescriptionKey: reason,
            NSLocalizedFailureReasonErrorKey: reason,
        ]))
    }
}
