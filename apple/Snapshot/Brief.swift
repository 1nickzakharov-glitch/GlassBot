import Foundation
import Security
import WidgetKit

// Only counts and alarm dates are visible on the wrist when the app is closed.
struct Brief: Codable, Equatable {
  var dates: [Date] = []
  var tasks = 0
  private static let key: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "dev.glassbot.brief",
    kSecAttrAccount as String: "snapshot",
  ]
  static func read() -> Brief {
    var query = key
    query[kSecReturnData as String] = true
    var raw: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &raw) == errSecSuccess,
      let data = raw as? Data, let value = try? JSONDecoder().decode(Self.self, from: data)
    else { return Brief() }
    return value
  }
  func publish() {
    guard let data = try? JSONEncoder().encode(self), Self.read() != self else { return }
    let values: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var result = SecItemUpdate(Self.key as CFDictionary, values as CFDictionary)
    if result == errSecItemNotFound {
      result = SecItemAdd(Self.key.merging(values) { _, v in v } as CFDictionary, nil)
    }
    if result == errSecSuccess { WidgetCenter.shared.reloadTimelines(ofKind: "Brief") }
  }
}
