import Network
import ReplayKit
import SwiftUI

@MainActor
final class SendModel: ObservableObject {
    struct Receiver: Identifiable, Hashable {
        let name: String
        let domain: String
        var host: String?
        var port: UInt16?
        var id: String { name + "." + domain }
    }

    @Published var receivers: [Receiver] = []
    @Published var networkBlocked = false
    @Published var checking = false
    @Published var codeRejected = false
    @Published var target: MirrorTarget?

    private var browser: NWBrowser?
    private var handoff: Handoff.Server?
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid

    func activate() {
        endBackgroundTask()
        startBrowsing()
        startHandoff() // 長く裏に回ると待ち受けが止まるので、戻るたびに作り直す
    }

    func deactivate() {
        browser?.cancel()
        browser = nil
        handoff?.stop()
        handoff = nil
    }

    /// 共有開始の直後に別のアプリへ移っても、相手の情報を渡し終えるまで動き続ける。
    func enterBackground() {
        browser?.cancel()
        browser = nil
        guard target != nil, backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask { [weak self] in
            MainActor.assumeIsolated { self?.endBackgroundTask() }
        }
        Task {
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            endBackgroundTask()
        }
    }

    func check(_ receiver: Receiver, code: String) {
        let candidate = MirrorTarget(name: receiver.name, domain: receiver.domain, code: code,
                                     host: receiver.host, port: receiver.port)
        checking = true
        codeRejected = false
        PairingCheck.run(endpoint: candidate.endpoint, code: code) { [weak self] ok in
            guard let self else { return }
            self.checking = false
            self.codeRejected = !ok
            if ok {
                self.target = candidate
                self.startHandoff()
            }
        }
    }

    func clearTarget() {
        target = nil
        handoff?.stop()
        handoff = nil
    }

    private func startHandoff() {
        handoff?.stop()
        handoff = target.flatMap { try? Handoff.Server(target: $0) }
        try? handoff?.start()
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    private func startBrowsing() {
        browser?.cancel()
        let parameters = NWParameters()
        parameters.includePeerToPeer = true
        let browser = NWBrowser(for: .bonjour(type: Pairing.serviceType, domain: nil), using: parameters)
        browser.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                switch state {
                case .waiting, .failed: self?.networkBlocked = true
                case .ready: self?.networkBlocked = false
                default: break
                }
            }
        }
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let found = results.compactMap { result -> Receiver? in
                guard case let .service(name, _, domain, _) = result.endpoint else { return nil }
                return Receiver(name: name, domain: domain)
            }
            MainActor.assumeIsolated {
                self?.receivers = Set(found).sorted { $0.name < $1.name }
            }
        }
        browser.start(queue: .main)
        self.browser = browser
    }
}

struct SendView: View {
    @StateObject private var model = SendModel()
    @State private var selected: SendModel.Receiver?
    @State private var code = ""
    @State private var address = ""
    @FocusState private var codeFocused: Bool
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Form {
            if let target = model.target {
                ready(target)
            } else {
                receiverList
                addressEntry
                if let selected { codeEntry(selected) }
            }
        }
        .navigationTitle("この画面を見せる")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { model.activate() }
        .onDisappear { model.deactivate() }
        .onChange(of: scenePhase) { phase in
            if phase == .active { model.activate() }
            if phase == .background { model.enterBackground() }
        }
    }

    private var receiverList: some View {
        Section {
            if model.receivers.isEmpty {
                HStack(spacing: 12) {
                    ProgressView()
                    Text("探しています…")
                }
            }
            ForEach(model.receivers) { receiver in
                Button {
                    address = ""
                    select(receiver)
                } label: {
                    HStack {
                        Label(receiver.name, systemImage: "tv").foregroundStyle(Color.primary)
                        Spacer()
                        if receiver == selected { Image(systemName: "checkmark") }
                    }
                }
            }
        } header: {
            Text("映す先")
        } footer: {
            Text(model.networkBlocked
                 ? "「設定」アプリでWi-Fiと、このアプリの「ローカルネットワーク」をオンにしてください。"
                 : "映す側の端末で「ここに映す」を開いてください。両方の端末でWi-Fiをオンにします。")
        }
    }

    private func select(_ receiver: SendModel.Receiver) {
        selected = receiver
        code = ""
        model.codeRejected = false
        codeFocused = true
    }

    private var addressEntry: some View {
        Section {
            DisclosureGroup("一覧に出ないとき") {
                TextField("例: 192.168.1.5", text: $address)
                    .keyboardType(.numbersAndPunctuation)
                    .autocorrectionDisabled()
                Button("このアドレスを使う") {
                    guard let parsed = MirrorTarget.parseAddress(address) else { return }
                    select(.init(name: parsed.host, domain: "", host: parsed.host, port: parsed.port))
                }
                .disabled(MirrorTarget.parseAddress(address) == nil)
            }
        }
    }

    private func codeEntry(_ receiver: SendModel.Receiver) -> some View {
        Section {
            TextField("6桁のコード", text: $code)
                .keyboardType(.numberPad)
                .font(.title.monospacedDigit())
                .focused($codeFocused)
                .onChange(of: code) { value in
                    // 全角数字も受け付ける
                    let digits = String(value.compactMap(\.wholeNumberValue)
                        .map(String.init).joined().prefix(Pairing.codeLength))
                    if digits != value { code = digits }
                    if !digits.isEmpty { model.codeRejected = false }
                }
            Button {
                model.check(receiver, code: code)
            } label: {
                if model.checking { ProgressView() } else { Text("つなぐ") }
            }
            .disabled(code.count != Pairing.codeLength || model.checking)
        } header: {
            Text("「\(receiver.name)」に出ているコード")
        } footer: {
            if model.codeRejected {
                Text("つながりませんでした。コードと、映す側の画面が開いているかを確認してください。")
                    .foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder
    private func ready(_ target: MirrorTarget) -> some View {
        Section {
            VStack(spacing: 16) {
                Text("「\(target.name)」に映せます").font(.title3.bold())
                BroadcastPicker().frame(width: 96, height: 96)
                Text("上のボタンを押して「ブロードキャストを開始」を選びます。\nそのあとは、見せたいアプリに移動してください。")
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
        } footer: {
            Text("通知や入力中の文字も映ります。始める前に「おやすみモード」をオンにすると安心です。止めるときは、もう一度上のボタンを押すか、画面上部の赤い表示をタップします。")
        }
        Section {
            Button("映す先を選び直す") {
                model.clearTarget()
                selected = nil
                code = ""
            }
        }
    }
}

/// iOS標準の画面共有開始ボタン。
private struct BroadcastPicker: UIViewRepresentable {
    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 96, height: 96))
        picker.showsMicrophoneButton = false
        picker.preferredExtension = Self.extensionIdentifier
        picker.backgroundColor = .systemOrange
        picker.layer.cornerRadius = 48
        picker.clipsToBounds = true
        for case let button as UIButton in picker.subviews {
            button.imageView?.tintColor = .white
            button.accessibilityLabel = "画面共有を開始"
        }
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {}

    /// SideloadlyなどがバンドルIDを書き換えるので、固定値ではなく実物から読む。
    static var extensionIdentifier: String? {
        guard let folder = Bundle.main.builtInPlugInsURL,
              let items = try? FileManager.default.contentsOfDirectory(
                at: folder, includingPropertiesForKeys: nil) else { return nil }
        return items.first { $0.pathExtension == "appex" }
            .flatMap { Bundle(url: $0)?.bundleIdentifier }
    }
}
