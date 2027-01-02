import CryptoKit
import Foundation
import Network
import Security

enum Pairing {
    static let serviceType = "_miserumirror._tcp"
    static let codeLength = 6
    /// 一覧に出ないときにアドレスだけでつなげるよう、できるだけ同じポートで待つ。
    static let defaultPort: UInt16 = 47810

    static func newCode() -> String {
        String(format: "%06d", Int.random(in: 0..<1_000_000))
    }

    /// 6桁コードから作った共通鍵でTLS接続する。コードが違う相手とは接続が成立しない。
    /// peer-to-peerを有効にするので、Wi-Fiルーターがない会場でも端末同士で直接つながる。
    static func parameters(code: String) -> NWParameters {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 2
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        tcp.connectionTimeout = 8
        tcp.connectionDropTime = 6

        let tls = NWProtocolTLS.Options()
        let key = HMAC<SHA256>.authenticationCode(
            for: Data("MiseruMirror-v1".utf8), using: SymmetricKey(data: Data(code.utf8)))
        sec_protocol_options_add_pre_shared_key(
            tls.securityProtocolOptions,
            dispatchData(Data(key)) as __DispatchData,
            dispatchData(Data("MiseruMirror".utf8)) as __DispatchData)
        sec_protocol_options_append_tls_ciphersuite(
            tls.securityProtocolOptions,
            tls_ciphersuite_t(rawValue: UInt16(TLS_PSK_WITH_AES_128_GCM_SHA256))!)
        sec_protocol_options_set_max_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)

        let parameters = NWParameters(tls: tls, tcp: tcp)
        parameters.includePeerToPeer = true
        parameters.serviceClass = .interactiveVideo
        return parameters
    }

    private static func dispatchData(_ data: Data) -> DispatchData {
        data.withUnsafeBytes { DispatchData(bytes: $0) }
    }
}

/// 映す相手。アプリ本体から画面収録の拡張機能へ渡す。
struct MirrorTarget: Codable, Equatable {
    var name: String
    var domain: String
    var code: String

    /// アドレスを直接入力したときだけ入る
    var host: String?
    var port: UInt16?

    var endpoint: NWEndpoint {
        if let host, let port = port.flatMap(NWEndpoint.Port.init(rawValue:)) {
            return .hostPort(host: NWEndpoint.Host(host), port: port)
        }
        return .service(name: name, type: Pairing.serviceType, domain: domain, interface: nil)
    }

    /// 「192.168.1.5」または「192.168.1.5:50000」
    static func parseAddress(_ text: String) -> (host: String, port: UInt16)? {
        let parts = text.precomposedStringWithCompatibilityMapping
            .trimmingCharacters(in: .whitespaces).split(separator: ":", omittingEmptySubsequences: false)
        guard let host = parts.first, host.split(separator: ".").count == 4, IPv4Address(String(host)) != nil, parts.count <= 2 else { return nil }
        guard parts.count == 2 else { return (String(host), Pairing.defaultPort) }
        guard let port = UInt16(parts[1]), port > 0 else { return nil }
        return (String(host), port)
    }
}
