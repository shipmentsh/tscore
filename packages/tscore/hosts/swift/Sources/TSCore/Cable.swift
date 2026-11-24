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

/// TCP on the loopback.
enum Socket {
  static func connect(_ port: UInt16) -> Int32? {
    open(port) { Darwin.connect($0, $1, $2) == 0 }
  }

  static func listen(_ port: UInt16) -> Int32? {
    open(port) {
      var on: Int32 = 1
      setsockopt($0, SOL_SOCKET, SO_REUSEADDR, &on, socklen_t(MemoryLayout<Int32>.size))
      return bind($0, $1, $2) == 0 && Darwin.listen($0, 16) == 0
    }
  }

  private static func open(_ port: UInt16, _ use: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Bool) -> Int32? {
    let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    prepare(socket)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let works = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { use(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    if works { return socket }
    close(socket)
    return nil
  }

  static func prepare(_ socket: Int32) {
    var on: Int32 = 1
    setsockopt(socket, IPPROTO_TCP, TCP_NODELAY, &on, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  }

  /// How long a read waits, or with 0, until there's something.
  static func limit(_ socket: Int32, seconds: Int) {
    var limit = timeval(tv_sec: seconds, tv_usec: 0)
    setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
  }

  static func send(_ socket: Int32, _ text: String) {
    var text = text
    text.withUTF8 { _ = send(socket, UnsafeRawBufferPointer($0)) }
  }

  static func send(_ socket: Int32, _ bytes: UnsafeRawBufferPointer) -> Bool {
    var sent = 0
    while sent < bytes.count {
      let count = Darwin.send(socket, bytes.baseAddress! + sent, bytes.count - sent, 0)
      if count < 0 && errno == EINTR { continue }
      if count <= 0 { return false }
      sent += count
    }
    return true
  }

  /// The next line, a byte at a time, so what follows it is read whole.
  static func line(_ socket: Int32) -> Data? {
    var line = Data()
    var byte: UInt8 = 0
    while line.count < 65536, recv(socket, &byte, 1, 0) == 1 {
      if byte == 10 { return line }
      line.append(byte)
    }
    return nil
  }

  static func copy(_ from: Int32, _ to: Int32) {
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      let count = recv(from, &chunk, chunk.count, 0)
      if count < 0 && errno == EINTR { continue }
      if count <= 0 { break }
      guard chunk.withUnsafeBytes({ send(to, UnsafeRawBufferPointer(rebasing: $0[..<count])) }) else { break }
    }
    shutdown(to, SHUT_WR)
    shutdown(from, SHUT_RD)
  }
}
