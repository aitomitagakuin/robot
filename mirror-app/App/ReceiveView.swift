import Darwin
import SwiftUI

@MainActor
final class ReceiveModel: ObservableObject {
    @Published var status: ReceiverServer.Status = .starting
    let code = Pairing.newCode()
    let video = MirrorVideoUIView()
    private var server: ReceiverServer?

    func start(name: String) {
        guard server == nil else { return }
        let server = ReceiverServer(code: code, serviceName: name)
        server.onStatus = { [weak self, weak server] status in
            guard let self, let server, server === self.server else { return }
            if status != .showing { self.video.clear() }
            if status == .showing { self.video.extraQuarterTurns = 0 }
            self.status = status
        }
        server.onFrame = { [weak self, weak server] sample, orientation in
            guard let self, server === self.server else { return }
            self.video.show(sample, orientation: orientation)
        }
        video.onNeedsKeyframe = { [weak server] in server?.requestKeyframe() }
        self.server = server
        server.start()
    }

    func stop() {
        server?.stop()
        server = nil
        status = .starting
        video.clear()
    }

    func disconnect() { server?.disconnectActive() }
}

struct ReceiveView: View {
    @StateObject private var model = ReceiveModel()
    @AppStorage("displayName") private var savedName = ""
    @State private var editedName = ""
    @State private var editingName = false
    @State private var showsControls = true
    @Environment(\.scenePhase) private var scenePhase

    private var name: String { savedName.isEmpty ? UIDevice.current.model : savedName }
    private var isShowing: Bool { model.status == .showing }

    var body: some View {
        ZStack {
            MirrorVideoView(view: model.video)
                .ignoresSafeArea()
                .opacity(isShowing ? 1 : 0)
                .onTapGesture { withAnimation { showsControls.toggle() } }
            if isShowing {
                if showsControls { controls }
            } else {
                waiting
            }
        }
        .navigationTitle(isShowing ? "" : "ここに映す")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(isShowing ? .hidden : .visible, for: .navigationBar)
        .statusBarHidden(isShowing)
        .persistentSystemOverlays(isShowing ? .hidden : .automatic)
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true // 見せている途中で画面を消さない
            model.start(name: name)
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            model.stop()
        }
        .onChange(of: scenePhase) { phase in
            if phase == .background { model.stop() }
            if phase == .active { model.start(name: name) }
        }
        .onChange(of: model.status) { status in
            guard status == .showing else { return }
            showsControls = true
            Task {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                withAnimation { showsControls = false }
            }
        }
        .alert("この端末の名前", isPresented: $editingName) {
            TextField("例: 教室のiPad", text: $editedName)
            Button("保存") {
                savedName = String(editedName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(15))
                model.stop()
                model.start(name: name)
            }
            Button("キャンセル", role: .cancel) {}
        } message: {
            Text("見せる側の一覧に表示されます")
        }
    }

    private var waiting: some View {
        ScrollView {
            VStack(spacing: 24) {
                if model.status == .failed {
                    Text("準備できませんでした").font(.title2.bold())
                    Text("「設定」アプリでWi-Fiと、このアプリの「ローカルネットワーク」をオンにしてください。")
                        .multilineTextAlignment(.center)
                    Button("もう一度試す") {
                        model.stop()
                        model.start(name: name)
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button {
                        editedName = name
                        editingName = true
                    } label: {
                        Label(name, systemImage: "pencil").font(.title3)
                    }
                    Text("コード").font(.headline).foregroundStyle(.secondary)
                    Text(model.code)
                        .font(.system(size: 84, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .kerning(6)
                        .lineLimit(1)
                        .minimumScaleFactor(0.4)
                        .accessibilityLabel(model.code.map(String.init).joined(separator: " "))
                    Text("見せる側の端末で「この画面を見せる」を開き、\n「\(name)」を選んでこのコードを入れてください。")
                        .multilineTextAlignment(.center)
                    if case .waiting(let port) = model.status, let address = wifiAddress() {
                        let text = port == Pairing.defaultPort ? address : "\(address):\(port)"
                        Text("一覧に出ないときは、このアドレスを入力: \(text)")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }
            }
            .padding()
            .padding(.top, 48)
            .frame(maxWidth: .infinity)
        }
    }

    private var controls: some View {
        VStack {
            Spacer()
            HStack(spacing: 16) {
                Button {
                    model.video.extraQuarterTurns = (model.video.extraQuarterTurns + 1) % 4
                } label: { Label("回転", systemImage: "rotate.right") }
                Button(role: .destructive) { model.disconnect() } label: {
                    Label("終了", systemImage: "xmark")
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.bottom, 24)
        }
    }
}

/// Wi-FiのIPv4アドレス。
private func wifiAddress() -> String? {
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0 else { return nil }
    defer { freeifaddrs(list) }
    for item in sequence(first: list, next: { $0?.pointee.ifa_next }) {
        guard let entry = item?.pointee, let address = entry.ifa_addr,
              address.pointee.sa_family == UInt8(AF_INET),
              String(cString: entry.ifa_name) == "en0" else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count),
                       nil, 0, NI_NUMERICHOST) == 0 { return String(cString: host) }
    }
    return nil
}
