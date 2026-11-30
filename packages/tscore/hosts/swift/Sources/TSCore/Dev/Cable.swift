import Foundation

/// A phone can't reach the Mac it's plugged into, so over the cable tscore dev reaches the app, which listens on the phone's
/// own loopback. Its connections start with a line that says what they're for: the core, or the app's requests to localhost,
/// which is the Mac's while tscore dev runs, as in the simulator.
final class Cable: @unchecked Sendable {
  private struct Hello: Decodable { let core: String?; let local: String? }
  private struct Wanted: Encodable { let port: UInt16 }

  private let folder: String
  private let ports: [UInt16]
  private let lock = NSCondition()
  // Guarded by lock. tscore dev makes the next connection once the last one is in use.
  private var core: Int32?
  private var local: Int32?
  private var serving = false

  /// A phone's, or with TSCORE_CABLE, a Mac app's on that port, for tscore's own check of this.
  static func port(_ name: String) -> UInt16? {
    #if os(iOS) && !targetEnvironment(simulator)
    UInt16(45000 + Engine.hash(name) % 2000)
    #else
    ProcessInfo.processInfo.environment["TSCORE_CABLE"].flatMap { UInt16($0) }
    #endif
  }

  init(port: UInt16, folder: String, ports: [UInt16]) {
    self.folder = folder
    self.ports = ports
    Thread.detachNewThread { [self] in Cable.listen(port, accept) }
  }

  /// tscore dev's connection for the core, when there's one by then.
  func core(within seconds: Double) -> Int32? { take(\.core, within: seconds) }

  private func take(_ kind: ReferenceWritableKeyPath<Cable, Int32?>, within seconds: Double) -> Int32? {
    lock.withLock {
      let limit = Date(timeIntervalSinceNow: seconds)
      while self[keyPath: kind] == nil, lock.wait(until: limit) {}
      defer { self[keyPath: kind] = nil }
      return self[keyPath: kind]
    }
  }

  /// Only tscore dev for this project knows its folder: another app on the phone can't read this one's.
  private func accept(_ socket: Int32) {
    Socket.limit(socket, seconds: 2)
    let hello = Socket.line(socket).flatMap { try? Engine.decoder.decode(Hello.self, from: $0) }
    Socket.limit(socket, seconds: 0)
    let kind: ReferenceWritableKeyPath<Cable, Int32?>
    if hello?.core == folder { kind = \.core } else if hello?.local == folder { kind = \.local } else { return _ = close(socket) }
    lock.withLock {
      if let last = self[keyPath: kind] { close(last) }
      self[keyPath: kind] = socket
      lock.broadcast()
      guard kind == \.local, !serving else { return }
      serving = true
      for port in ports { Thread.detachNewThread { [self] in Cable.listen(port) { self.carry($0, to: port) } } }
    }
  }

  private func carry(_ socket: Int32, to port: UInt16) {
    Thread.detachNewThread { [self] in
      guard let mac = take(\.local, within: 2) else { return _ = close(socket) }
      Socket.send(mac, json(Wanted(port: port)) + "\n")
      let done = DispatchGroup()
      for (from, to) in [(socket, mac), (mac, socket)] {
        done.enter()
        Thread.detachNewThread {
          Socket.copy(from, to)
          done.leave()
        }
      }
      done.wait()
      close(socket)
      close(mac)
    }
  }

  /// iOS takes a suspended app's listener without telling it, so each is open for a while.
  private static func listen(_ port: UInt16, _ accepted: (Int32) -> Void) {
    while true {
      if let listener = Socket.listen(port) {
        var each = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
        while poll(&each, 1, 2000) > 0 {
          let socket = Darwin.accept(listener, nil, nil)
          if socket < 0 { break }
          Socket.prepare(socket)
          accepted(socket)
        }
        close(listener)
      }
      Thread.sleep(forTimeInterval: 0.01)
    }
  }
}
