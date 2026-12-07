import CryptoKit
import Foundation
import SQLite3

/// The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox, tagged with the
/// core's generation so a reloaded core never gets an older one's.
final class IO: @unchecked Sendable {
  unowned let engine: Engine
  let generation: Int
  let lock = NSLock()
  let timerQueue = DispatchQueue(label: "tscore.timers")
  /// Keychain calls can wait on a system prompt, so they run here rather than on the core's thread.
  let secretQueue = DispatchQueue(label: "tscore.secrets")
  /// Files can be large, so they're read and written here, in the order the cores asked, a reloaded one's too.
  static let fileQueue = DispatchQueue(label: "tscore.files")
  // Guarded by lock.
  var timers: [Int: DispatchSourceTimer] = [:]
  var fetches: [Int: URLSessionDataTask] = [:]
  var sockets: [Int: URLSessionWebSocketTask] = [:]
  // On the core's thread.
  var databases: [Int: OpaquePointer] = [:]
  var lastDatabase = 0

  init(engine: Engine, generation: Int) {
    self.engine = engine
    self.generation = generation
  }

  var grants: Grants { engine.grants }

  func answer(_ id: Int, _ value: String, more: Bool = false) {
    engine.answer(id, ok: true, value: value, more: more, generation: generation)
  }

  func refuse(_ id: Int, _ code: String, _ message: String) {
    engine.refuse(id, code: code, message: message, generation: generation)
  }

  /// Cancels its timers, fetches and sockets and closes its databases, for a dev reload. Requests still running answer no one.
  func stop() {
    let (timers, fetches, sockets) = lock.withLock {
      defer {
        self.timers.removeAll()
        self.fetches.removeAll()
        self.sockets.removeAll()
      }
      return (self.timers, self.fetches, self.sockets)
    }
    timers.values.forEach { $0.cancel() }
    fetches.values.forEach { $0.cancel() }
    sockets.values.forEach { $0.cancel(with: .goingAway, reason: nil) }
    databases.values.forEach { sqlite3_close($0) }
    databases.removeAll()
  }

  func handle(_ message: Outgoing) {
    let id = message.id ?? 0
    switch message.op {
    case "timer": startTimer(id, ms: message.ms ?? 0)
    case "cancel": cancelTimer(message.target ?? 0)
    case "fetch": fetch(id, message)
    case "fetch.cancel": cancelFetch(message.target ?? 0)
    case "websocket.open": openSocket(id, message)
    case "websocket.send": sendOnSocket(message)
    case "websocket.close": closeSocket(message)
    case "sqlite.open", "sqlite.exec", "sqlite.run", "sqlite.get", "sqlite.all", "sqlite.close": sqlite(id, message)
    case "secret.get", "secret.set", "secret.delete": secretQueue.async { self.secret(id, message) }
    case "kv.get", "kv.set", "kv.delete", "kv.keys": keyValue(id, message)
    case "file.read", "file.write", "file.list", "file.delete": file(id, message)
    case "crypto.digest", "crypto.hmac", "crypto.encrypt", "crypto.decrypt", "crypto.pbkdf2", "crypto.generate", "crypto.sign",
      "crypto.verify", "crypto.derive":
      crypto(id, message)
    case "log": log(message)
    default: refuse(id, "invalid", "The host has no handler for \(message.op)")
    }
  }

  /// The request for a URL the grants allow, checked as it will be sent, or nil after refusing it.
  func request(_ id: Int, _ kind: String, _ message: Outgoing) -> URLRequest? {
    let address = message.url ?? ""
    guard let url = URL(string: address)?.standardized else {
      refuse(id, "invalid", "\(address) isn't a URL")
      return nil
    }
    guard grants.allowsURL(kind, url.absoluteString) else {
      refuse(id, "refused", grants.missing(kind, origin(address)))
      return nil
    }
    var request = URLRequest(url: url)
    // As fetch outside a browser: cookies are the core's to keep and send.
    request.httpShouldHandleCookies = false
    for pair in message.headers ?? [] where pair.count == 2 { request.addValue(pair[1], forHTTPHeaderField: pair[0]) }
    return request
  }

  func origin(_ address: String) -> String {
    guard let url = URL(string: address), let scheme = url.scheme, let host = url.host() else { return address }
    return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
  }

  /// A file of one of the core's folders, named as every host names it, so no name reaches another folder.
  func named(_ folder: String, _ name: String) -> URL {
    engine.folder.appending(path: "\(folder)/\(IO.fileName(name))")
  }

  /// `k` and the name's UTF-8 in lowercase hex, or past 200 characters `h` and its SHA-256 in hex, whose file starts
  /// with the name (see `stored`).
  static func fileName(_ name: String) -> String {
    let hex = "k" + Data(name.utf8).hex
    return hex.count <= 200 ? hex : "h" + Data(SHA256.hash(data: Data(name.utf8))).hex
  }

  /// What a name's file holds: the value, after the name for an `h` file.
  static func stored(_ name: String, _ value: Data) -> Data {
    guard fileName(name).hasPrefix("h") else { return value }
    let key = Data(name.utf8)
    return Data("\(key.count)\n".utf8) + key + value
  }

  /// A file's name and value, from its file name and bytes, or nil for a file that isn't a name's.
  static func unstored(_ file: String, _ contents: Data?) -> (name: String, value: Data?)? {
    if file.hasPrefix("k"), let bytes = Data(hex: file.dropFirst()), let name = String(data: bytes, encoding: .utf8) {
      return (name, contents)
    }
    guard file.hasPrefix("h"), file.count == 65, let contents, let newline = contents.firstIndex(of: 10),
      let length = Int(String(decoding: contents[contents.startIndex..<newline], as: UTF8.self)),
      contents.endIndex - newline - 1 >= length,
      let name = String(data: contents[(newline + 1)..<(newline + 1 + length)], encoding: .utf8)
    else { return nil }
    return (name, Data(contents[(newline + 1 + length)...]))
  }

  /// The file an app:/ path names, in the core's files folder. Each part after app:/ must be a name: not empty, . or .., and without :, \ or NUL.
  func appFile(_ path: String) throws -> URL {
    let parts = path.hasPrefix("app:/") ? path.dropFirst(5).split(separator: "/", omittingEmptySubsequences: false) : []
    guard !parts.isEmpty, !parts.contains(where: { ["", ".", ".."].contains($0) || $0.contains("\\") || $0.contains("\0") || $0.contains(":") }) else {
      throw Refusal(code: "invalid", message: "\(path) must start with app:/ and have no empty, . or .. parts, and no :, \\ or NUL")
    }
    return engine.folder.appending(path: "files").appending(path: String(path.dropFirst(5)))
  }

  /// UTF-16 code unit order, as JavaScript sorts strings.
  func byCodeUnit(_ a: String, _ b: String) -> Bool {
    a.utf16.lexicographicallyPrecedes(b.utf16)
  }

  private func log(_ message: Outgoing) {
    let text = message.message ?? ""
    switch message.level {
    case "debug": engine.log.debug("\(text, privacy: .public)")
    case "warn": engine.log.warning("\(text, privacy: .public)")
    case "error": engine.log.error("\(text, privacy: .public)")
    default: engine.log.info("\(text, privacy: .public)")
    }
  }
}

/// A request refused with a code of its own rather than error.
struct Refusal: Error {
  let code: String
  let message: String
}

extension Data {
  var hex: String { map { String(format: "%02x", $0) }.joined() }

  /// Bytes from lowercase hex, or nil when it isn't.
  init?(hex: Substring) {
    guard hex.count % 2 == 0 else { return nil }
    var bytes = [UInt8]()
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      guard let byte = UInt8(hex[index..<next], radix: 16), hex[index..<next] == hex[index..<next].lowercased() else { return nil }
      bytes.append(byte)
      index = next
    }
    self.init(bytes)
  }
}
