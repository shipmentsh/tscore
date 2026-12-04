import CommonCrypto
import CryptoKit
import Foundation
import Security

/// A key as crypto.* requests carry it: a JWK's own members, in base64url.
struct JWK: Codable {
  var kty: String?
  var crv: String?
  var k: String?
  var x: String?
  var y: String?
  var d: String?
  var n: String?
  var e: String?
  var p: String?
  var q: String?
  var dp: String?
  var dq: String?
  var qi: String?
}

/// crypto.subtle's requests, answered with CryptoKit, CommonCrypto for PBKDF2 and SecKey for RSA, off the core's thread.
extension IO {
  func crypto(_ id: Int, _ message: Outgoing) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        self.answer(id, try Cryptography(message).run())
      } catch let refusal as Refusal {
        self.refuse(id, refusal.code, refusal.message)
      } catch {
        self.refuse(id, "failed", error.localizedDescription)
      }
    }
  }
}

private func failed(_ message: String) -> Refusal { Refusal(code: "failed", message: message) }
private func unsupported(_ message: String) -> Refusal { Refusal(code: "unsupported", message: message) }

private struct Cryptography {
  let message: Outgoing
  init(_ message: Outgoing) { self.message = message }

  var name: String { message.name ?? "" }
  var key: JWK { message.key ?? JWK() }

  /// The answer's value, as JSON text.
  func run() throws -> String {
    switch message.op {
    case "crypto.digest": return bytes(try digest(bytes(message.data)))
    case "crypto.hmac": return bytes(try hmac(member(key.k, "k"), bytes(message.data)))
    case "crypto.encrypt": return bytes(try encrypt())
    case "crypto.decrypt": return bytes(try decrypt())
    case "crypto.pbkdf2": return bytes(try pbkdf2())
    case "crypto.generate": return json(try generate())
    case "crypto.sign": return bytes(try sign())
    case "crypto.verify": return (try verify()) ? "true" : "false"
    case "crypto.derive": return bytes(try derive())
    default: throw Refusal(code: "invalid", message: "The host has no handler for \(message.op)")
    }
  }

  // Hashes

  func digest(_ data: Data) throws -> Data {
    switch message.hash {
    case "SHA-1": return Data(Insecure.SHA1.hash(data: data))
    case "SHA-256": return Data(SHA256.hash(data: data))
    case "SHA-384": return Data(SHA384.hash(data: data))
    case "SHA-512": return Data(SHA512.hash(data: data))
    default: throw unsupported("\(message.hash ?? "") isn't a hash")
    }
  }

  func hmac(_ secret: Data, _ data: Data) throws -> Data {
    let key = SymmetricKey(data: secret)
    switch message.hash {
    case "SHA-1": return Data(HMAC<Insecure.SHA1>.authenticationCode(for: data, using: key))
    case "SHA-256": return Data(HMAC<SHA256>.authenticationCode(for: data, using: key))
    case "SHA-384": return Data(HMAC<SHA384>.authenticationCode(for: data, using: key))
    case "SHA-512": return Data(HMAC<SHA512>.authenticationCode(for: data, using: key))
    default: throw unsupported("\(message.hash ?? "") isn't a hash")
    }
  }

  // AES-GCM

  func encrypt() throws -> Data {
    let sealed = try AES.GCM.seal(bytes(message.data), using: SymmetricKey(data: member(key.k, "k")), nonce: nonce(), authenticating: bytes(message.additionalData))
    return sealed.ciphertext + sealed.tag
  }

  func decrypt() throws -> Data {
    let data = try bytes(message.data)
    guard data.count >= 16 else { throw failed("The data is shorter than its tag") }
    do {
      let box = try AES.GCM.SealedBox(nonce: nonce(), ciphertext: data.dropLast(16), tag: data.suffix(16))
      return try AES.GCM.open(box, using: SymmetricKey(data: member(key.k, "k")), authenticating: bytes(message.additionalData))
    } catch let refusal as Refusal {
      throw refusal
    } catch {
      throw failed("The data doesn't match its tag")
    }
  }

  func nonce() throws -> AES.GCM.Nonce {
    do { return try AES.GCM.Nonce(data: bytes(message.iv)) } catch { throw unsupported("AES-GCM's iv must be at least 12 bytes here") }
  }

  // PBKDF2

  func pbkdf2() throws -> Data {
    let password = try member(key.k, "k")
    let salt = try bytes(message.salt)
    let prf: CCPseudoRandomAlgorithm
    switch message.hash {
    case "SHA-1": prf = CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1)
    case "SHA-256": prf = CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256)
    case "SHA-384": prf = CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA384)
    case "SHA-512": prf = CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA512)
    default: throw unsupported("\(message.hash ?? "") isn't a hash")
    }
    let iterations = message.iterations ?? 0
    guard iterations > 0 else { throw failed("PBKDF2 needs at least one iteration") }
    var out = Data(count: (message.length ?? 0) / 8)
    let count = out.count
    let status = out.withUnsafeMutableBytes { derived in
      password.withUnsafeBytes { passwordBytes in
        salt.withUnsafeBytes { saltBytes in
          CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2), passwordBytes.baseAddress?.assumingMemoryBound(to: CChar.self), password.count,
            saltBytes.baseAddress?.assumingMemoryBound(to: UInt8.self), salt.count, prf, UInt32(iterations),
            derived.baseAddress?.assumingMemoryBound(to: UInt8.self), count)
        }
      }
    }
    guard status == kCCSuccess else { throw failed("PBKDF2 failed (\(status))") }
    return out
  }

  // Keys

  func generate() throws -> JWK {
    switch name {
    case "ECDSA", "ECDH":
      switch message.namedCurve {
      case "P-256":
        let key = P256.Signing.PrivateKey()
        return ecJWK("P-256", key.rawRepresentation, key.publicKey.rawRepresentation)
      case "P-384":
        let key = P384.Signing.PrivateKey()
        return ecJWK("P-384", key.rawRepresentation, key.publicKey.rawRepresentation)
      default: throw unsupported("The curve \(message.namedCurve ?? "") isn't supported")
      }
    case "Ed25519":
      let key = Curve25519.Signing.PrivateKey()
      return JWK(kty: "OKP", crv: name, x: key.publicKey.rawRepresentation.base64url, d: key.rawRepresentation.base64url)
    case "X25519":
      let key = Curve25519.KeyAgreement.PrivateKey()
      return JWK(kty: "OKP", crv: name, x: key.publicKey.rawRepresentation.base64url, d: key.rawRepresentation.base64url)
    case "RSASSA-PKCS1-v1_5", "RSA-PSS":
      let exponent = try bytes(message.publicExponent).drop { $0 == 0 }
      guard exponent == Data([1, 0, 1]) else { throw unsupported("RSA keys here have the public exponent 65537") }
      let attributes: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits: message.modulusLength ?? 0]
      var error: Unmanaged<CFError>?
      guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error),
        let der = SecKeyCopyExternalRepresentation(key, &error) as Data?
      else { throw failed(cfMessage(error, "The RSA key couldn't be made")) }
      let values = try DER.integers(der)
      guard values.count == 9 else { throw failed("The RSA key came back in an unknown form") }
      let v = values.map(\.base64url)
      return JWK(kty: "RSA", n: v[1], e: v[2], p: v[4], q: v[5], dp: v[6], dq: v[7], qi: v[8]).withD(v[3])
    default: throw unsupported("\(name) keys aren't generated here")
    }
  }

  func ecJWK(_ crv: String, _ d: Data, _ point: Data) -> JWK {
    let size = point.count / 2
    return JWK(kty: "EC", crv: crv, x: point.prefix(size).base64url, y: point.suffix(size).base64url, d: d.base64url)
  }

  // Signatures

  func sign() throws -> Data {
    let data = try bytes(message.data)
    switch name {
    case "ECDSA":
      let d = try member(key.d, "d")
      switch key.crv {
      case "P-256": return try P256.Signing.PrivateKey(rawRepresentation: d).signature(for: hashed(data)).rawRepresentation
      case "P-384": return try P384.Signing.PrivateKey(rawRepresentation: d).signature(for: hashed(data)).rawRepresentation
      default: throw unsupported("The curve \(key.crv ?? "") isn't supported")
      }
    case "Ed25519":
      return try Curve25519.Signing.PrivateKey(rawRepresentation: member(key.d, "d")).signature(for: data)
    case "RSASSA-PKCS1-v1_5", "RSA-PSS":
      var error: Unmanaged<CFError>?
      guard let signature = SecKeyCreateSignature(try rsaKey(), try rsaAlgorithm(), data as CFData, &error) as Data? else {
        throw failed(cfMessage(error, "The data couldn't be signed"))
      }
      return signature
    default: throw unsupported("\(name) doesn't sign here")
    }
  }

  func verify() throws -> Bool {
    let data = try bytes(message.data)
    let signature = try bytes(message.signature)
    switch name {
    case "ECDSA":
      let point = try member(key.x, "x") + member(key.y, "y")
      switch key.crv {
      case "P-256":
        guard let parsed = try? P256.Signing.ECDSASignature(rawRepresentation: signature) else { return false }
        return try P256.Signing.PublicKey(rawRepresentation: point).isValidSignature(parsed, for: hashed(data))
      case "P-384":
        guard let parsed = try? P384.Signing.ECDSASignature(rawRepresentation: signature) else { return false }
        return try P384.Signing.PublicKey(rawRepresentation: point).isValidSignature(parsed, for: hashed(data))
      default: throw unsupported("The curve \(key.crv ?? "") isn't supported")
      }
    case "Ed25519":
      return try Curve25519.Signing.PublicKey(rawRepresentation: member(key.x, "x")).isValidSignature(signature, for: data)
    case "RSASSA-PKCS1-v1_5", "RSA-PSS":
      return SecKeyVerifySignature(try rsaKey(), try rsaAlgorithm(), data as CFData, signature as CFData, nil)
    default: throw unsupported("\(name) doesn't verify here")
    }
  }

  /// The data's digest under the request's hash, which ECDSA signs.
  func hashed(_ data: Data) throws -> any Digest {
    switch message.hash {
    case "SHA-1": return Insecure.SHA1.hash(data: data)
    case "SHA-256": return SHA256.hash(data: data)
    case "SHA-384": return SHA384.hash(data: data)
    case "SHA-512": return SHA512.hash(data: data)
    default: throw unsupported("\(message.hash ?? "") isn't a hash")
    }
  }

  /// The RSA key as SecKey takes it: PKCS#1 DER, built from the JWK's numbers.
  func rsaKey() throws -> SecKey {
    let isPrivate = key.d != nil
    let names: [(String?, String)] =
      isPrivate
      ? [(key.n, "n"), (key.e, "e"), (key.d, "d"), (key.p, "p"), (key.q, "q"), (key.dp, "dp"), (key.dq, "dq"), (key.qi, "qi")]
      : [(key.n, "n"), (key.e, "e")]
    let numbers = try names.map { try member($0.0, $0.1) }
    let der = DER.sequence((isPrivate ? [Data([0])] : []) + numbers)
    let attributes: [CFString: Any] = [
      kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: isPrivate ? kSecAttrKeyClassPrivate : kSecAttrKeyClassPublic,
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateWithData(der as CFData, attributes as CFDictionary, &error) else {
      throw failed(cfMessage(error, "The RSA key isn't valid"))
    }
    return key
  }

  func rsaAlgorithm() throws -> SecKeyAlgorithm {
    let pss = name == "RSA-PSS"
    let hashLength = ["SHA-1": 20, "SHA-256": 32, "SHA-384": 48, "SHA-512": 64][message.hash ?? ""]
    if pss, let hashLength, message.saltLength != hashLength {
      throw unsupported("RSA-PSS's salt is as long as its hash here, \(hashLength) bytes")
    }
    switch message.hash {
    case "SHA-1": return pss ? .rsaSignatureMessagePSSSHA1 : .rsaSignatureMessagePKCS1v15SHA1
    case "SHA-256": return pss ? .rsaSignatureMessagePSSSHA256 : .rsaSignatureMessagePKCS1v15SHA256
    case "SHA-384": return pss ? .rsaSignatureMessagePSSSHA384 : .rsaSignatureMessagePKCS1v15SHA384
    case "SHA-512": return pss ? .rsaSignatureMessagePSSSHA512 : .rsaSignatureMessagePKCS1v15SHA512
    default: throw unsupported("\(message.hash ?? "") isn't a hash")
    }
  }

  // Agreement

  func derive() throws -> Data {
    guard let other = message.public else { throw failed("\(name) needs the other side's public key") }
    let d = try member(key.d, "d")
    let secret: SharedSecret
    switch (name, key.crv) {
    case ("ECDH", "P-256"):
      secret = try P256.KeyAgreement.PrivateKey(rawRepresentation: d).sharedSecretFromKeyAgreement(
        with: P256.KeyAgreement.PublicKey(rawRepresentation: member(other.x, "x") + member(other.y, "y")))
    case ("ECDH", "P-384"):
      secret = try P384.KeyAgreement.PrivateKey(rawRepresentation: d).sharedSecretFromKeyAgreement(
        with: P384.KeyAgreement.PublicKey(rawRepresentation: member(other.x, "x") + member(other.y, "y")))
    case ("X25519", _):
      secret = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: d).sharedSecretFromKeyAgreement(
        with: Curve25519.KeyAgreement.PublicKey(rawRepresentation: member(other.x, "x")))
    default: throw unsupported("\(name) on \(key.crv ?? "") isn't supported")
    }
    return secret.withUnsafeBytes { Data($0) }
  }

  // Bytes

  func bytes(_ base64: String?) throws -> Data {
    guard let data = Data(base64Encoded: base64 ?? "") else { throw Refusal(code: "invalid", message: "Bytes must be base64") }
    return data
  }

  func bytes(_ data: Data) -> String { json(data.base64EncodedString()) }

  func member(_ value: String?, _ name: String) throws -> Data {
    guard let value, let data = Data(base64url: value) else { throw failed("The key has no \(name)") }
    return data
  }

  func cfMessage(_ error: Unmanaged<CFError>?, _ fallback: String) -> String {
    error.map { ($0.takeRetainedValue() as Error).localizedDescription } ?? fallback
  }
}

extension JWK {
  fileprivate func withD(_ d: String) -> JWK {
    var copy = self
    copy.d = d
    return copy
  }
}

/// Just enough DER for RSA's PKCS#1 keys.
private enum DER {
  static func sequence(_ numbers: [Data]) -> Data {
    tlv(0x30, numbers.reduce(Data()) { $0 + integer($1) })
  }

  static func integer(_ value: Data) -> Data {
    var trimmed = Data(value.drop { $0 == 0 })
    if trimmed.isEmpty { trimmed = Data([0]) }
    if trimmed.first! & 0x80 != 0 { trimmed.insert(0, at: 0) }
    return tlv(0x02, trimmed)
  }

  static func tlv(_ tag: UInt8, _ body: Data) -> Data {
    var length = Data()
    if body.count < 128 {
      length.append(UInt8(body.count))
    } else {
      var size = body.count
      var digits = [UInt8]()
      while size > 0 {
        digits.insert(UInt8(size & 255), at: 0)
        size >>= 8
      }
      length.append(0x80 | UInt8(digits.count))
      length.append(contentsOf: digits)
    }
    return Data([tag]) + length + body
  }

  /// The unsigned INTEGERs of a SEQUENCE, as SecKey exports an RSA key.
  static func integers(_ der: Data) throws -> [Data] {
    let bytes = [UInt8](der)
    var at = 0
    func read() throws -> (tag: UInt8, body: ArraySlice<UInt8>) {
      guard at + 2 <= bytes.count else { throw failed("The key's DER is cut short") }
      let tag = bytes[at]
      var length = Int(bytes[at + 1])
      at += 2
      if length > 127 {
        let count = length - 128
        length = 0
        for _ in 0..<count {
          guard at < bytes.count else { throw failed("The key's DER is cut short") }
          length = length * 256 + Int(bytes[at])
          at += 1
        }
      }
      guard at + length <= bytes.count else { throw failed("The key's DER is cut short") }
      defer { at += length }
      return (tag, bytes[at..<(at + length)])
    }
    let outer = try read()
    guard outer.tag == 0x30 else { throw failed("The key's DER isn't a sequence") }
    at = outer.body.startIndex
    var out = [Data]()
    while at < outer.body.endIndex {
      let field = try read()
      guard field.tag == 0x02 else { throw failed("The key's DER isn't as expected") }
      out.append(Data(field.body.drop { $0 == 0 }))
    }
    return out
  }
}

extension Data {
  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  init?(base64url: String) {
    var text = base64url.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    self.init(base64Encoded: text)
  }
}
