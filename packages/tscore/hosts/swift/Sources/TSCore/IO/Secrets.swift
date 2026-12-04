import Foundation
import Security

/// Secrets, in the Keychain.
extension IO {
  func secret(_ id: Int, _ message: Outgoing) {
    let name = message.name ?? ""
    guard grants.allows("secret.keep", name) else { return refuse(id, "refused", grants.missing("secret.keep", name)) }
    #if os(macOS) && DEBUG
    if !IO.dataProtectionKeychain { return unsignedSecret(id, message) }
    #endif
    var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "tscore.\(engine.name)", kSecAttrAccount: name]
    #if os(macOS)
    // Without the entitlement, as some apps outside the App Store are, the login keychain: it has no accessibility classes.
    let accessible = IO.dataProtectionKeychain
    if accessible { query[kSecUseDataProtectionKeychain] = true }
    #else
    let accessible = true
    #endif
    switch message.op {
    case "secret.get":
      var found: CFTypeRef?
      let status = SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found)
      if status == errSecItemNotFound { return answer(id, "null") }
      guard status == errSecSuccess, let data = found as? Data else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, json(String(decoding: data, as: UTF8.self)))
    case "secret.set":
      // Updated in place, so a failure never leaves the name without its old value.
      let value: [CFString: Any] = [kSecValueData: Data((message.value ?? "").utf8)]
      var status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
      if status == errSecItemNotFound {
        var attributes = query.merging(value) { $1 }
        if accessible { attributes[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly }
        status = SecItemAdd(attributes as CFDictionary, nil)
      }
      guard status == errSecSuccess else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, "null")
    default:
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, "null")
    }
  }

  #if os(macOS) && DEBUG
  /// Debug builds signed without a team can't use the modern keychain, and the login keychain asks for a password after every build, so those keep secrets in a file only this user can read.
  private func unsignedSecret(_ id: Int, _ message: Outgoing) {
    let file = named("secrets", message.name ?? "")
    do {
      switch message.op {
      case "secret.get":
        guard let value = IO.unstored(file.lastPathComponent, try? Data(contentsOf: file))?.value else { return answer(id, "null") }
        answer(id, json(String(decoding: value, as: UTF8.self)))
      case "secret.set":
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard FileManager.default.createFile(atPath: file.path, contents: IO.stored(message.name ?? "", Data((message.value ?? "").utf8)), attributes: [.posixPermissions: 0o600]) else { return refuse(id, "error", "the secret couldn't be written") }
        answer(id, "null")
      default:
        try? FileManager.default.removeItem(at: file)
        answer(id, "null")
      }
    } catch {
      refuse(id, "error", error.localizedDescription)
    }
  }
  #endif

  #if os(macOS)
  /// The Mac's modern keychain, as on iPhone.
  private static let dataProtectionKeychain: Bool = {
    let probe: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "tscore.probe", kSecUseDataProtectionKeychain: true]
    let status = SecItemAdd(probe.merging([kSecValueData: Data()]) { $1 } as CFDictionary, nil)
    SecItemDelete(probe as CFDictionary)
    return status != errSecMissingEntitlement
  }()
  #endif

  private func keychainMessage(_ status: OSStatus) -> String {
    (SecCopyErrorMessageString(status, nil) as String?) ?? "Keychain error \(status)"
  }
}
