import SwiftUI

@main
struct MiseruMirrorApp: App {
    var body: some Scene {
        WindowGroup { HomeView().tint(.orange) }
    }
}

enum Screen: String, Hashable { case send, receive }

struct HomeView: View {
    @State private var path: [Screen] = {
        #if DEBUG
        // CIで画面を撮影するため: 起動引数 -startScreen receive
        if let name = UserDefaults.standard.string(forKey: "startScreen"),
           let screen = Screen(rawValue: name) { return [screen] }
        #endif
        return []
    }()

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(spacing: 20) {
                    Text("この端末をどちらに使いますか？")
                        .font(.title2.bold())
                        .multilineTextAlignment(.center)
                        .padding(.vertical, 12)
                    choice(.receive, icon: "tv", title: "ここに映す",
                           detail: "大きく見せる側。先にこちらを開きます")
                    choice(.send, icon: "iphone.radiowaves.left.and.right", title: "この画面を見せる",
                           detail: "操作する側。この端末の画面を送ります")
                }
                .frame(maxWidth: 560)
                .padding()
                .frame(maxWidth: .infinity)
            }
            .navigationTitle("みせるミラー")
            .navigationDestination(for: Screen.self) { screen in
                switch screen {
                case .send: SendView()
                case .receive: ReceiveView()
                }
            }
        }
    }

    private func choice(_ screen: Screen, icon: String, title: String, detail: String) -> some View {
        NavigationLink(value: screen) {
            HStack(spacing: 20) {
                Image(systemName: icon).font(.system(size: 36)).frame(width: 64)
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.title3.bold()).foregroundStyle(Color.primary)
                    Text(detail).font(.subheadline).foregroundStyle(Color.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
            }
            .padding(24)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20))
        }
        .buttonStyle(.plain)
    }
}
