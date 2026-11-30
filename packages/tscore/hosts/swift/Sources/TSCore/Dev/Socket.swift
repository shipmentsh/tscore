import Foundation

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
