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
  // Guarded by lock.
  var timers: [Int: DispatchSourceTimer] = [:]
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

  /// Cancels its timers and sockets and closes its databases, for a dev reload. Requests still running answer no one.
  func stop() {
    let (timers, sockets) = lock.withLock {
      defer {
        self.timers.removeAll()
        self.sockets.removeAll()
      }
      return (self.timers, self.sockets)
    }
    timers.values.forEach { $0.cancel() }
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
    case "websocket.open": openSocket(id, message)
    case "websocket.send": sendOnSocket(message)
    case "websocket.close": closeSocket(message)
    case "sqlite.open", "sqlite.exec", "sqlite.run", "sqlite.all", "sqlite.close": sqlite(id, message)
    case "secret.get", "secret.set", "secret.delete": secretQueue.async { self.secret(id, message) }
    case "kv.get", "kv.set", "kv.delete": keyValue(id, message)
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

  private func origin(_ address: String) -> String {
    guard let url = URL(string: address), let scheme = url.scheme, let host = url.host() else { return address }
    return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
  }

  /// A file of one of the core's folders, its name percent-encoded so no name reaches another folder.
  func named(_ folder: String, _ name: String) -> URL {
    let key = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    return engine.folder.appending(path: "\(folder)/\(key)")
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
