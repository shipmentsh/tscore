import Foundation
import Security
import SQLite3
import os

/// What the app can hand the core's I/O, such as its own URLSession for proxies, pinning or logging.
public struct Handlers: Sendable {
  public var session: URLSession
  /// Where `app:/` paths and key-value files live. Defaults to Application Support.
  public var storage: URL

  public init(session: URLSession = .shared, storage: URL = URL.applicationSupportDirectory) {
    self.session = session
    self.storage = storage
  }
}

/// The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.
struct Grants: Sendable {
  let lines: Set<String>

  init(_ lines: [String]) {
    self.lines = Set(lines)
  }

  /// A URL grant covers that URL, the paths under it, and its query strings, never a path that climbs out with `..`.
  func allowsURL(_ kind: String, _ url: String) -> Bool {
    let path = url.prefix { $0 != "?" && $0 != "#" }
    if path.range(of: #"/(%2e|\.){1,2}(/|$)"#, options: [.regularExpression, .caseInsensitive]) != nil { return false }
    return lines.contains { line in
      guard line.hasPrefix("\(kind) ") else { return false }
      let prefix = String(line.dropFirst(kind.count + 1))
      return url == prefix || url.hasPrefix(prefix.hasSuffix("/") ? prefix : "\(prefix)/") || url.hasPrefix("\(prefix)?")
    }
  }

  /// The localhost ports the URL grants name.
  var localPorts: [UInt16] {
    let ports = lines.compactMap { line -> UInt16? in
      guard let url = line.split(separator: " ").last.flatMap({ URL(string: String($0)) }), ["localhost", "127.0.0.1"].contains(url.host()) else { return nil }
      return url.port.flatMap(UInt16.init(exactly:))
    }
    return Array(Set(ports))
  }

  func allows(_ kind: String, _ value: String) -> Bool {
    lines.contains("\(kind) \(value)")
  }

  func missing(_ kind: String, _ value: String) -> String {
    "The core needs the grant \"\(kind) \(value)\": add it to the grants its entry file exports"
  }
}

/// The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox, tagged with the
/// core's generation so a reloaded core never gets an older one's.
final class IO: @unchecked Sendable {
  private unowned let engine: Engine
  private let generation: Int
  private let lock = NSLock()
  private let timerQueue = DispatchQueue(label: "tscore.timers")
  /// Keychain calls can wait on a system prompt, so they run here rather than on the core's thread.
  private let secretQueue = DispatchQueue(label: "tscore.secrets")
  // Guarded by lock.
  private var timers: [Int: DispatchSourceTimer] = [:]
  private var sockets: [Int: URLSessionWebSocketTask] = [:]
  // On the core's thread.
  private var databases: [Int: OpaquePointer] = [:]
  private var lastDatabase = 0

  init(engine: Engine, generation: Int) {
    self.engine = engine
    self.generation = generation
  }

  private var grants: Grants { engine.grants }

  private func answer(_ id: Int, _ value: String, more: Bool = false) {
    engine.answer(id, ok: true, value: value, more: more, generation: generation)
  }

  private func refuse(_ id: Int, _ code: String, _ message: String) {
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

  // MARK: Timers

  private func startTimer(_ id: Int, ms: Double) {
    // scheduler.yield(): the answer goes behind what's already waiting.
    if ms <= 0 { return answer(id, "") }
    let timer = DispatchSource.makeTimerSource(queue: timerQueue)
    timer.schedule(deadline: .now() + .microseconds(Int(ms * 1000)), leeway: .milliseconds(1))
    timer.setEventHandler { [self] in
      guard lock.withLock({ timers.removeValue(forKey: id) }) != nil else { return }
      answer(id, "")
    }
    lock.withLock { timers[id] = timer }
    timer.resume()
  }

  private func cancelTimer(_ id: Int) {
    lock.withLock { timers.removeValue(forKey: id) }?.cancel()
  }

  // MARK: fetch

  private struct Fetched: Encodable { let status: Int; let statusText: String; let url: String; let headers: [[String]]; let body: String }

  private func fetch(_ id: Int, _ message: Outgoing) {
    let address = message.url ?? ""
    guard let url = URL(string: address)?.standardized else { return refuse(id, "invalid", "\(address) isn't a URL") }
    guard grants.allowsURL("net.fetch", url.absoluteString) else { return refuse(id, "refused", grants.missing("net.fetch", origin(address))) }
    var request = URLRequest(url: url)
    request.httpMethod = message.method ?? "GET"
    // As fetch outside a browser: cookies are the core's to keep and send.
    request.httpShouldHandleCookies = false
    for pair in message.headers ?? [] where pair.count == 2 { request.addValue(pair[1], forHTTPHeaderField: pair[0]) }
    if let body = message.body { request.httpBody = Data(body.utf8) }
    engine.handlers.session.dataTask(with: request) { [self] data, response, error in
      if let error = error as? URLError {
        let code = error.code == .timedOut ? "timeout" : [.notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost].contains(error.code) ? "offline" : "error"
        return refuse(id, code, error.localizedDescription)
      }
      if let error { return refuse(id, "error", error.localizedDescription) }
      let http = response as? HTTPURLResponse
      let fields = (http?.allHeaderFields ?? [:]).map { (String(describing: $0.key), String(describing: $0.value)) }
      var headers = fields.filter { $0.0.lowercased() != "set-cookie" }.map { [$0.0, $0.1] }
      // URLSession joins Set-Cookie headers with commas, as dates have, so they're parsed and sent one each.
      if let url = response?.url {
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: Dictionary(fields, uniquingKeysWith: { $1 }), for: url) {
          let gone = cookie.expiresDate.map { $0 <= .now } ?? false
          headers.append(["set-cookie", "\(cookie.name)=\(cookie.value)\(gone ? "; Max-Age=0" : "")"])
        }
      }
      let status = http?.statusCode ?? 0
      let fetched = Fetched(status: status, statusText: HTTPURLResponse.localizedString(forStatusCode: status), url: response?.url?.absoluteString ?? address, headers: headers, body: String(decoding: data ?? Data(), as: UTF8.self))
      answer(id, json(fetched))
    }.resume()
  }

  private func origin(_ address: String) -> String {
    guard let url = URL(string: address), let scheme = url.scheme, let host = url.host() else { return address }
    return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
  }

  // MARK: WebSocket

  fileprivate struct News: Encodable { let type: String; var data: String? = nil; var code: Int? = nil; var reason: String? = nil }

  private func openSocket(_ id: Int, _ message: Outgoing) {
    let address = message.url ?? ""
    guard let url = URL(string: address)?.standardized else { return refuse(id, "invalid", "\(address) isn't a URL") }
    guard grants.allowsURL("net.websocket", url.absoluteString) else { return refuse(id, "refused", grants.missing("net.websocket", origin(address))) }
    var request = URLRequest(url: url)
    request.httpShouldHandleCookies = false
    for pair in message.headers ?? [] where pair.count == 2 { request.addValue(pair[1], forHTTPHeaderField: pair[0]) }
    if let protocols = message.protocols, !protocols.isEmpty { request.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol") }
    let task = engine.handlers.session.webSocketTask(with: request)
    task.delegate = SocketEvents(io: self, id: id)
    lock.withLock { sockets[id] = task }
    task.resume()
    listen(id, task)
  }

  private func listen(_ id: Int, _ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)): news(id, News(type: "message", data: text))
      case .success(.data(let data)): news(id, News(type: "message", data: String(decoding: data, as: UTF8.self)))
      case .success: break
      case .failure:
        return closed(id, code: task.closeCode == .invalid ? 1006 : task.closeCode.rawValue, reason: task.closeReason.map { String(decoding: $0, as: UTF8.self) } ?? "")
      }
      listen(id, task)
    }
  }

  fileprivate func news(_ id: Int, _ news: News) {
    answer(id, json(news), more: true)
  }

  fileprivate func closed(_ id: Int, code: Int, reason: String) {
    guard lock.withLock({ sockets.removeValue(forKey: id) }) != nil else { return }
    if code == 1006 { news(id, News(type: "error")) }
    answer(id, json(News(type: "close", code: code, reason: reason)))
  }

  private func sendOnSocket(_ message: Outgoing) {
    let id = message.socket ?? 0
    guard let task = lock.withLock({ sockets[id] }) else { return }
    task.send(.string(message.data ?? "")) { [weak self] error in
      if error != nil { self?.closed(id, code: 1006, reason: "") }
    }
  }

  private func closeSocket(_ message: Outgoing) {
    let id = message.socket ?? 0
    let code = message.code ?? 1000
    lock.withLock { sockets[id] }?.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: message.reason.map { Data($0.utf8) })
    closed(id, code: code, reason: message.reason ?? "")
  }


  // MARK: SQLite, on the core's thread

  private struct RunResult: Encodable { let changes: Int; let lastInsertRowid: Int64 }

  private func sqlite(_ id: Int, _ message: Outgoing) {
    do {
      switch message.op {
      case "sqlite.open":
        let path = message.path ?? ""
        guard grants.allows("sqlite.open", path) else { return refuse(id, "refused", grants.missing("sqlite.open", path)) }
        let file = try appFile(path)
        var db: OpaquePointer?
        guard sqlite3_open(file.path, &db) == SQLITE_OK, let db else {
          defer { sqlite3_close(db) }
          throw SQLiteError(db)
        }
        lastDatabase += 1
        databases[lastDatabase] = db
        answer(id, String(lastDatabase))
      case "sqlite.exec":
        let db = try database(message)
        guard sqlite3_exec(db, message.sql ?? "", nil, nil, nil) == SQLITE_OK else { throw SQLiteError(db) }
        answer(id, "null")
      case "sqlite.run":
        let db = try database(message)
        _ = try rows(db, message)
        answer(id, json(RunResult(changes: Int(sqlite3_changes(db)), lastInsertRowid: sqlite3_last_insert_rowid(db))))
      case "sqlite.all":
        answer(id, json(try rows(try database(message), message)))
      default:
        let db = try database(message)
        databases[message.db ?? 0] = nil
        sqlite3_close(db)
        answer(id, "null")
      }
    } catch {
      refuse(id, "error", String(describing: error))
    }
  }

  private func database(_ message: Outgoing) throws -> OpaquePointer {
    guard let db = databases[message.db ?? 0] else { throw SQLiteError(message: "The database is closed") }
    return db
  }

  private func rows(_ db: OpaquePointer, _ message: Outgoing) throws -> [[String: SQLValue]] {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, message.sql ?? "", -1, &statement, nil) == SQLITE_OK, let statement else { throw SQLiteError(db) }
    defer { sqlite3_finalize(statement) }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (index, value) in (message.params ?? []).enumerated() {
      let at = Int32(index + 1)
      switch value {
      case .null: sqlite3_bind_null(statement, at)
      case .integer(let number): sqlite3_bind_int64(statement, at, number)
      case .real(let number): sqlite3_bind_double(statement, at, number)
      case .text(let text): sqlite3_bind_text(statement, at, text, -1, transient)
      }
    }
    var result: [[String: SQLValue]] = []
    while true {
      let step = sqlite3_step(statement)
      if step == SQLITE_DONE { return result }
      guard step == SQLITE_ROW else { throw SQLiteError(db) }
      var row: [String: SQLValue] = [:]
      for column in 0..<sqlite3_column_count(statement) {
        let name = String(cString: sqlite3_column_name(statement, column))
        switch sqlite3_column_type(statement, column) {
        case SQLITE_INTEGER: row[name] = .integer(sqlite3_column_int64(statement, column))
        case SQLITE_FLOAT: row[name] = .real(sqlite3_column_double(statement, column))
        case SQLITE_NULL: row[name] = .null
        default: row[name] = .text(String(cString: sqlite3_column_text(statement, column)))
        }
      }
      result.append(row)
    }
  }

  private func appFile(_ path: String) throws -> URL {
    guard path.hasPrefix("app:/") else { throw SQLiteError(message: "\(path) must start with app:/") }
    let relative = String(path.dropFirst(5))
    guard !relative.split(separator: "/").contains("..") else { throw SQLiteError(message: "\(path) can't leave the app's storage") }
    let file = engine.handlers.storage.appending(path: "tscore/\(engine.name)/\(relative)")
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    return file
  }

  // MARK: Secrets, in the Keychain

  private func secret(_ id: Int, _ message: Outgoing) {
    let name = message.name ?? ""
    guard grants.allows("secret.keep", name) else { return refuse(id, "refused", grants.missing("secret.keep", name)) }
    #if os(macOS)
    if !IO.dataProtectionKeychain { return unsignedSecret(id, message) }
    #endif
    var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "tscore.\(engine.name)", kSecAttrAccount: name]
    #if os(macOS)
    query[kSecUseDataProtectionKeychain] = true
    #endif
    switch message.op {
    case "secret.get":
      var found: CFTypeRef?
      let status = SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found)
      if status == errSecItemNotFound { return answer(id, "null") }
      guard status == errSecSuccess, let data = found as? Data else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, json(String(decoding: data, as: UTF8.self)))
    case "secret.set":
      SecItemDelete(query as CFDictionary)
      let attributes = query.merging([kSecValueData: Data((message.value ?? "").utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
      let status = SecItemAdd(attributes as CFDictionary, nil)
      guard status == errSecSuccess else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, "null")
    default:
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { return refuse(id, "error", keychainMessage(status)) }
      answer(id, "null")
    }
  }

  #if os(macOS)
  /// Builds signed without a team can't use the modern keychain, and the login keychain asks for a password after every build, so those keep secrets in a file only this user can read.
  private func unsignedSecret(_ id: Int, _ message: Outgoing) {
    let key = (message.name ?? "").addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    let file = engine.handlers.storage.appending(path: "tscore/\(engine.name)/secrets/\(key)")
    do {
      switch message.op {
      case "secret.get":
        guard let value = try? String(contentsOf: file, encoding: .utf8) else { return answer(id, "null") }
        answer(id, json(value))
      case "secret.set":
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard FileManager.default.createFile(atPath: file.path, contents: Data((message.value ?? "").utf8), attributes: [.posixPermissions: 0o600]) else { return refuse(id, "error", "the secret couldn't be written") }
        answer(id, "null")
      default:
        try? FileManager.default.removeItem(at: file)
        answer(id, "null")
      }
    } catch {
      refuse(id, "error", error.localizedDescription)
    }
  }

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

  // MARK: Key-value files

  private func keyValue(_ id: Int, _ message: Outgoing) {
    let key = (message.name ?? "").addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    let file = engine.handlers.storage.appending(path: "tscore/\(engine.name)/kv/\(key)")
    do {
      switch message.op {
      case "kv.get":
        let value = try? String(contentsOf: file, encoding: .utf8)
        answer(id, value.map { json($0) } ?? "null")
      case "kv.set":
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data((message.value ?? "").utf8).write(to: file, options: .atomic)
        answer(id, "null")
      default:
        try? FileManager.default.removeItem(at: file)
        answer(id, "null")
      }
    } catch {
      refuse(id, "error", error.localizedDescription)
    }
  }

  // MARK: console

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

/// Tells the core when its WebSocket opens and closes. The task keeps it while the socket runs, so the app's own
/// session, with its delegate, carries sockets as it does fetch.
private final class SocketEvents: NSObject, URLSessionWebSocketDelegate, Sendable {
  let io: IO
  let id: Int

  init(io: IO, id: Int) {
    self.io = io
    self.id = id
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    io.news(id, IO.News(type: "open"))
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    io.closed(id, code: closeCode.rawValue, reason: reason.map { String(decoding: $0, as: UTF8.self) } ?? "")
  }
}

enum SQLValue: Codable, Sendable {
  case null, integer(Int64), real(Double), text(String)

  init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let number = try? container.decode(Int64.self) { self = .integer(number) }
    else if let number = try? container.decode(Double.self) { self = .real(number) }
    else { self = .text(try container.decode(String.self)) }
  }

  func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .integer(let number): try container.encode(number)
    case .real(let number): try container.encode(number)
    case .text(let text): try container.encode(text)
    }
  }
}

struct SQLiteError: Error, CustomStringConvertible {
  let description: String

  init(_ db: OpaquePointer?) {
    description = db.map { String(cString: sqlite3_errmsg($0)) } ?? "SQLite couldn't open the database"
  }

  init(message: String) {
    description = message
  }
}
