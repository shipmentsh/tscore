import Foundation

/// The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.
struct Grants: Sendable {
  let lines: Set<String>

  init(_ lines: [String]) {
    self.lines = Set(lines)
  }

  /// A URL grant covers that URL, the paths under it, and its query strings, never a path that climbs out with `..`, `..;` among them.
  func allowsURL(_ kind: String, _ url: String) -> Bool {
    let path = url.prefix { $0 != "?" && $0 != "#" }
    if path.range(of: #"(?:/|%2f|\\|%5c)(?:%2e|\.){1,2}(?:[/\\;]|%2f|%5c|$)"#, options: [.regularExpression, .caseInsensitive]) != nil { return false }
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

  /// A folder grant covers that folder and every path under it.
  func allowsFolder(_ kind: String, _ path: String) -> Bool {
    lines.contains { line in
      guard line.hasPrefix("\(kind) ") else { return false }
      let folder = line.hasSuffix("/") ? line.dropFirst(kind.count + 1).dropLast() : line.dropFirst(kind.count + 1)
      return path == folder || path.hasPrefix("\(folder)/")
    }
  }

  func allows(_ kind: String, _ value: String) -> Bool {
    lines.contains("\(kind) \(value)")
  }

  func missing(_ kind: String, _ value: String) -> String {
    "The core needs the grant \"\(kind) \(value)\": add it to the grants its entry file exports"
  }
}
