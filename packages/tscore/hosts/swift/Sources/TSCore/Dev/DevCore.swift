import Foundation
import os

/// A core running in tscore dev: a loopback socket carrying JSON lines both ways, a blank line ending each of the core's
/// turns. It ends when tscore dev has another to take its place, or stops.
final class DevCore: Sendable {
  struct App: Sendable {
    let name: String
    /// The project's .tscore/reload, where tscore dev writes its port.
    let folder: String
    let api: [String: String]
    let cable: Cable?
    let id = UUID().uuidString
  }

  private struct Attach: Encodable {
    struct Fields: Encodable { let id: String; let folder: String; let api: [String: String]; let platform: String; let device: String; let app: String; let pid: Int32; let resources: String }
    let attach: Fields
  }
  private struct Attached: Decodable { let attached: Bool?; let refused: String? }

  private let socket: Int32
  private static let refusal = OSAllocatedUnfairLock<String?>(initialState: nil)

  /// Connects, when tscore dev is running and takes this app. With `within`, only when its core is ready by then.
  init?(_ app: App, log: Logger, within seconds: Int? = nil) {
    guard let found = app.cable.map({ $0.core(within: 0.5) }) ?? DevCore.port(app).flatMap(Socket.connect) else { return nil }
    socket = found
    write(json(Attach(attach: .init(id: app.id, folder: app.folder, api: app.api, platform: DevCore.platform, device: DevCore.device, app: Bundle.main.bundleIdentifier ?? app.name, pid: getpid(), resources: Bundle.main.resourcePath ?? ""))))
    Socket.limit(socket, seconds: seconds ?? 0)
    let answer = Socket.line(socket).flatMap { try? Engine.decoder.decode(Attached.self, from: $0) }
    Socket.limit(socket, seconds: 0)
    if answer?.attached == true { return }
    close(socket)
    if let refused = answer?.refused {
      let told = DevCore.refusal.withLock { last in
        defer { last = refused }
        return last == refused
      }
      if !told { log.error("tscore dev: \(refused, privacy: .public)") }
    }
    return nil
  }

  var library: CoreLibrary {
    CoreLibrary(
      initialize: {},
      drain: {},
      receive: { bytes, count in
        guard let bytes else { return }
        self.write(String(decoding: UnsafeBufferPointer(start: bytes, count: count), as: UTF8.self))
      },
      setSend: { _, _ in 0 },
      setPanicSink: { _, _ in })
  }

  /// Gives each turn's lines until the core goes.
  func read(_ turn: ([Data]) -> Void) {
    var received = Data()
    var chunk = [UInt8](repeating: 0, count: 65536)
    var searched = 0
    while true {
      let count = recv(socket, &chunk, chunk.count, 0)
      if count < 0 && errno == EINTR { continue }
      if count <= 0 { break }
      received.append(chunk, count: count)
      while let end = received.range(of: Data([10, 10]), in: searched..<received.count) {
        turn(received[..<end.lowerBound].split(separator: 10).map { Data($0) })
        received = Data(received[end.upperBound...])
        searched = 0
      }
      searched = max(0, received.count - 1)
    }
    close(socket)
  }

  private func write(_ line: String) {
    Socket.send(socket, line + "\n")
  }

  /// Where tscore dev listens. A sandboxed app that can't read the folder tries the port its core's name gives.
  private static func port(_ app: App) -> UInt16? {
    if let text = try? String(contentsOfFile: "\(app.folder)/dev", encoding: .utf8) { return text.split(separator: " ").first.flatMap { UInt16($0) } }
    return access(app.folder, R_OK) == 0 ? nil : UInt16(45000 + Engine.hash(app.name) % 2000)
  }

  private static var platform: String {
    #if os(macOS)
    "macos"
    #elseif targetEnvironment(simulator)
    "ios-simulator"
    #else
    "ios"
    #endif
  }

  private static var device: String {
    #if os(macOS)
    return "Mac"
    #elseif targetEnvironment(simulator)
    return ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] ?? "iOS"
    #else
    var system = utsname()
    uname(&system)
    return withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix(4), as: UTF8.self) } == "iPad" ? "iPad" : "iPhone"
    #endif
  }
}

extension Engine {
  /// FNV-1a, as tscore dev computes it, for the ports a core's name gives.
  static func hash(_ name: String) -> UInt32 {
    name.utf8.reduce(2166136261) { ($0 ^ UInt32($1)) &* 16777619 }
  }
}
