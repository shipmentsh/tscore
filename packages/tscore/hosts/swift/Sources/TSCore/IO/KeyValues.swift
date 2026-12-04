import Foundation

/// Key-value files, one per key, on the core's thread.
extension IO {
  func keyValue(_ id: Int, _ message: Outgoing) {
    let file = named("kv", message.name ?? "")
    do {
      switch message.op {
      case "kv.get":
        let value = IO.unstored(file.lastPathComponent, try? Data(contentsOf: file))?.value
        answer(id, value.map { json(String(decoding: $0, as: UTF8.self)) } ?? "null")
      case "kv.keys":
        answer(id, json(keys()))
      case "kv.set":
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try IO.stored(message.name ?? "", Data((message.value ?? "").utf8)).write(to: file, options: .atomic)
        answer(id, "null")
      default:
        try? FileManager.default.removeItem(at: file)
        answer(id, "null")
      }
    } catch {
      refuse(id, "error", error.localizedDescription)
    }
  }

  /// Each file's key, skipping files that aren't one, such as a write's temporary file.
  private func keys() -> [String] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: engine.folder.appending(path: "kv").path)) ?? []
    let folder = engine.folder.appending(path: "kv")
    let keys = names.compactMap { file in
      IO.unstored(file, file.hasPrefix("h") ? try? Data(contentsOf: folder.appending(path: file)) : nil)?.name
    }
    return keys.sorted(by: byCodeUnit)
  }
}
