#!/bin/bash
# 署名なしのアーカイブ build/MiseruMirror.xcarchive を作る。引数: ビルド番号
set -euo pipefail
cd "$(dirname "$0")"
xcodegen generate
xcodebuild -project MiseruMirror.xcodeproj -scheme MiseruMirror -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/MiseruMirror.xcarchive \
  CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION="${1:-1}" archive | xcbeautify --quiet
app=build/MiseruMirror.xcarchive/Products/Applications/MiseruMirror.app
test -d "$app/PlugIns/MirrorBroadcast.appex"
test -f "$app/PrivacyInfo.xcprivacy"
# App Store Connectは、iOS 26以降のSDKで作ったアプリだけを受け付ける
sdk=$(plutil -extract DTSDKName raw "$app/Info.plist")
echo "SDK: $sdk / ビルド番号: $(plutil -extract CFBundleVersion raw "$app/Info.plist")"
version=${sdk#iphoneos}
test "${version%%.*}" -ge 26
