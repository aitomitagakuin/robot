# みせるミラー

iPhone・iPad・Windows PCの画面を、別の端末や、Fire TV Stickをつけたテレビにそのまま映すアプリです。教室やイベントで操作を見せる用途を想定しています。

| 見せる側 ＼ 映す側 | iPhone / iPad | Windows | テレビ（Fire TV） |
|---|---|---|---|
| iPhone / iPad | ○ | ○ | ○ |
| Windows | ○ | ○ | ○ |

映るのは画面だけで、音は送りません。映す側に出せるのは一度に1台で、別の人が始めるとその人の画面に切り替わります。

## 使い方

1. 両方の端末を同じWi-Fiにつなぎます。
2. 映す側で「ここに映す」を開くと、6桁のコードが出ます。テレビではアプリを開くだけで出ます。
3. 見せる側で「この画面を見せる」を開き、映す側を選んでコードを入れます。
4. 見せる画面を選びます。
   - **iPhone / iPad**: オレンジのボタン →「ブロードキャストを開始」。そのあと見せたいアプリへ移動します。
   - **Windows**: 「見せる画面を選ぶ」から、画面全体かウィンドウを選びます。

iPhoneとiPadの間は、Wi-Fiルーターがない場所でも直接つながる設計です（Wi-Fiはオンにしておきます）。WindowsやFire TVとの間は同じネットワークが必要です。

テレビに映している間は、リモコンの決定ボタンで回転、戻るボタンで終了します。

## 入れ方

GitHubの **Actions** → 「みせるミラー」→ 緑のチェックがついた最新の実行を開き、下の **Artifacts** からダウンロードしてZIPを展開します。

### Windows

`MiseruMirror.exe` を開くだけです。画面の表示にMicrosoft Edgeを使います。

- 「WindowsによってPCが保護されました」と出たら、「詳細情報」→「実行」。開発者の署名がないために出ます。
- 初回のファイアウォールの確認は「許可」を選びます。許可しないと、他の端末から見つけられません。

### iPhone / iPad（TestFlight。Apple Developer Programの登録が必要）

端末だけで入れられ、1つの版を90日使えます。

最初の1回だけ、次を準備します。

1. [Identifiers](https://developer.apple.com/account/resources/identifiers/list) で「＋」→「App IDs」→「App」を選び、Bundle IDを Explicit の `jp.miserumirror.app` で登録します。
2. [App Store Connect](https://appstoreconnect.apple.com/apps) の「アプリ」→「＋」→「新規アプリ」で、iOS、日本語、上のBundle IDを選んで作ります。SKUは `miserumirror` など好きな文字でかまいません。
3. App Store Connectの「ユーザとアクセス」→「統合」→「App Store Connect API」で、**チームキー**を「Admin」で作り、`.p8` ファイルをダウンロードします（1回しかできません）。
4. GitHubのリポジトリの **Settings → Secrets and variables → Actions** で、次の4つを登録します。キーの中身は、チャットやファイルとしてリポジトリに置かないでください。

   | 名前 | 値 |
   |---|---|
   | `ASC_KEY_ID` | キーID |
   | `ASC_ISSUER_ID` | Issuer ID |
   | `ASC_KEY_P8` | `.p8` ファイルをメモ帳で開いた中身すべて |
   | `APPLE_TEAM_ID` | [メンバーシップの詳細](https://developer.apple.com/account#MembershipDetailsCard)のチームID |

送るときは、GitHubの **Actions** →「TestFlightへ送る」→「Run workflow」を押します（このファイルがmasterに入ってから表示されます）。Appleの処理が終わったら、App Store Connectの「TestFlight」で内部テストのグループを作り、自分やスタッフを追加します。端末ではTestFlightアプリから入れます。

### iPhone / iPad（TestFlightを使わず、Windowsから入れる）

`MiseruMirror.ipa` を [Sideloadly](https://sideloadly.io) で入れます。

1. 端末をUSBでPCにつなぎ、端末側で「信頼」を押します。
2. Sideloadlyに `MiseruMirror.ipa` を入れ、Apple IDを入力して開始します。
   **App Extensions（PlugIns）を取り除く設定は使わないでください。** 取り除くと画面を送れません。
3. 端末の「設定」→「プライバシーとセキュリティ」→「デベロッパモード」をオンにして再起動します。
4. 「設定」→「一般」→「VPNとデバイス管理」で、自分のApple IDを信頼します。
5. アプリを開き、「ローカルネットワーク」の確認で「許可」を選びます。

無料のApple IDで入れたアプリは7日で開けなくなるので、イベントの前日などに入れ直してください。有料のApple Developer Program（年額）なら期限は1年です。

### テレビ（Fire TV Stick）

**先に機種を確認してください。** Fire TVの「設定」→「My Fire TV」→「バージョン情報」で、OSの名前と番号を見ます。

- **Fire OS 5〜8、14**: 使えます。
- **Vega OS（番号が1から始まる）**: 使えません。Fire TV Stick 4K Selectや、2026年発売のFire TV Stick HDなどです。自作アプリを入れる一般的な方法が用意されていません。

入れ方（Windowsから）:

1. 「バージョン情報」で機種名を選び、決定ボタンを7回押します。「My Fire TV」に戻ると「開発者オプション」が出ます。
2. 「開発者オプション」で「ADBデバッグ」をオンにします。
3. 「バージョン情報」→「ネットワーク」で、Fire TVのIPアドレスを確認します。
4. PCにGoogleの [SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) を入れ、展開したフォルダーに `MiseruMirrorTV.apk` を置きます。そのフォルダーでターミナルを開き、次を実行します（アドレスは手順3のもの）。

   ```
   .\adb connect 192.168.1.20
   .\adb install MiseruMirrorTV.apk
   ```

   最初にテレビへ確認が出たら「OK」を選びます。
5. 終わったら「ADBデバッグ」をオフに戻します。

新しい版に入れ替えて「INSTALL_FAILED_UPDATE_INCOMPATIBLE」と出たら、テレビで古い版をアンインストールしてから入れ直してください。

## うまくいかないとき

- **一覧に出ない**: 学校や施設のWi-Fiは、端末同士の通信を止めていることがあります。「一覧に出ないとき」から、映す側に表示されているアドレスを入れてみてください。それでもだめなら、Windowsの「モバイル ホットスポット」か持ち込みのルーターに全端末をつなぎます。
- **一部のアプリが黒く映る**: 動画配信サービスなど、著作権保護のある画面はOSが録画を止めています。
- **遅れる、カクつく**: 5GHzのWi-Fiを使い、端末同士を近づけます。回線が遅いときは、遅延をためないように途中の画面を飛ばします。

## プライバシー

- 映像は端末の間で直接、暗号化して送ります。外部のサーバーは使わず、録画もしません。
- 暗号の鍵は6桁のコードから作るため、同じWi-Fiで通信を記録して解析できる相手には破られる可能性があります。パスワード入力や個人情報の画面は映さないでください。
- 画面全体を見せている間は通知も映ります。始める前に「おやすみモード」をオンにしてください。

## 開発

- iOS版: `brew install xcodegen && xcodegen generate` のあと `MiseruMirror.xcodeproj` を開きます。
- Windows版: `windows/` で `npm ci`、`npm start`、`npm test`、`npm run build`。
- Fire TV版: `firetv/` で `gradle :app:assembleDebug`（Android SDKが必要）。
- 通信形式は `Shared/Wire.swift`、`windows/src/protocol.js`・`windows/ui/app.js`、`firetv/core` の `Wire.java` にあります。変えるときは必ず揃えてください。CIで実際につないで確かめています。
