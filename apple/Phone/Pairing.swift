import CryptoKit
import Foundation
import Network
import Security

struct Reply: Decodable {
  let state, result: String
  let profile: AgentFace
  var agentId: String?
  var history: Bool?
  var phoneUI: Bool?
}
struct Pairing {
  let host, pin, token: String
  static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "dev.glassbot.watch", kSecAttrAccount as String: "mac",
  ]
  init?(_ code: String) {
    let parts = code.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "|")
    guard parts.count == 3, IPv4Address(parts[0]) != nil,
      parts.dropFirst().allSatisfy({ $0.count == 64 && $0.allSatisfy(\.isHexDigit) })
    else { return nil }
    host = parts[0]
    pin = parts[1]
    token = parts[2]
  }
  static func load() -> Self? {
    var q = query
    q[kSecReturnData as String] = true
    var value: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &value) == errSecSuccess,
      let bytes = value as? Data
    else { return nil }
    return Self(String(decoding: bytes, as: UTF8.self))
  }
  func persist() -> Bool {
    let values: [String: Any] = [
      kSecValueData as String: Data([host, pin, token].joined(separator: "|").utf8),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = SecItemUpdate(Self.query as CFDictionary, values as CFDictionary)
    if status == errSecItemNotFound {
      return SecItemAdd(Self.query.merging(values) { _, v in v } as CFDictionary, nil)
        == errSecSuccess
    }
    return status == errSecSuccess
  }
  func workspace(_ fields: [String: String]) async throws -> Directory {
    var fields = fields
    fields["kind"] = "workspace"
    return try await transmit(fields)
  }
  func post(_ item: Capture) async throws -> Reply {
    var fields = ["id": item.id.uuidString, "text": item.text, "kind": item.kind]
    fields["agent"] = item.agent
    fields["session"] = item.session
    if item.kind == "audio" {
      fields["audio"] = try Data(contentsOf: item.file).base64EncodedString()
    }
    return try await transmit(fields)
  }
  struct WebReply: Decodable {
    let status: Int
    let json: String
  }
  func interface(_ body: Data) async throws -> WebReply { try await transmitData(body) }
  private func transmit<T: Decodable>(_ fields: [String: String]) async throws -> T {
    try await transmitData(JSONEncoder().encode(fields))
  }
  private func transmitData<T: Decodable>(_ body: Data) async throws -> T {
    var request = URLRequest(
      url: URL(string: "https://" + host + ":4319/capture")!, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = body
    let session = URLSession(configuration: .ephemeral, delegate: Pin(pin), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    let (data, response) = try await session.data(for: request)
    if let status = (response as? HTTPURLResponse)?.statusCode, [400, 403, 404].contains(status) {
      throw URLError(.noPermissionsToReadFile)
    }
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}

private final class Pin: NSObject, URLSessionTaskDelegate {
  let digest: String
  init(_ digest: String) { self.digest = digest }
  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard let trust = challenge.protectionSpace.serverTrust,
      let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
      SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) })
        .joined() == digest
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
