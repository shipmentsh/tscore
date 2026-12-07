import Foundation

/// Files at app:/ paths, on their own queue. A `files.keep` grant covers its folder and every path under it.
extension IO {
  /// What a file being written is called until it's whole, as on every host.
  static let writing = ".new#"

  func file(_ id: Int, _ message: Outgoing) {
    let path = message.path ?? ""
    let file: URL
    do { file = try appFile(path) } catch let refusal as Refusal { return refuse(id, refusal.code, refusal.message) } catch { return refuse(id, "error", error.localizedDescription) }
    guard grants.allowsFolder("files.keep", path) else { return refuse(id, "refused", grants.missing("files.keep", folder(of: path))) }
    IO.fileQueue.async { [self] in
      do {
        answer(id, try self.file(message.op, file, message.data))
      } catch let refusal as Refusal {
        refuse(id, refusal.code, refusal.message)
      } catch {
        refuse(id, "error", error.localizedDescription)
      }
    }
  }

  private func file(_ op: String, _ file: URL, _ data: String?) throws -> String {
    let manager = FileManager.default
    switch op {
    case "file.read":
      do { return json(try Data(contentsOf: file).base64EncodedString()) } catch CocoaError.fileReadNoSuchFile { return "null" }
    case "file.write":
      guard let bytes = Data(base64Encoded: data ?? "") else { throw Refusal(code: "invalid", message: "The file's data isn't base64") }
      try manager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      // Through a file of our own name rather than .atomic's, so file.list can leave one a crash left out.
      let next = file.path + IO.writing
      try bytes.write(to: URL(fileURLWithPath: next))
      guard rename(next, file.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
      return "null"
    case "file.list":
      do {
        return json(try manager.contentsOfDirectory(atPath: file.path).filter { !$0.hasSuffix(IO.writing) }.sorted(by: byCodeUnit))
      } catch CocoaError.fileReadNoSuchFile { return "[]" }
    default:
      do { try manager.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
      return "null"
    }
  }

  /// The folder a grant would name for the path.
  private func folder(of path: String) -> String {
    let folder = path.lastIndex(of: "/").map { String(path[..<$0]) } ?? ""
    if folder == "app:" { return "app:/" }
    return folder.isEmpty ? path : folder
  }
}
