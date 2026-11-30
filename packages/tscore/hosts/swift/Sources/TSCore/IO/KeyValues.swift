import Foundation

/// Key-value files, one per key, on the core's thread.
extension IO {
  func keyValue(_ id: Int, _ message: Outgoing) {
    let file = named("kv", message.name ?? "")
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
}
