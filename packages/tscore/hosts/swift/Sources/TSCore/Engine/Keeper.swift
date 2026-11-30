import Foundation
import os

/// The values of states marked keep, as files, so the first screen and app extensions can draw them before the core is ready.
/// Writes happen off the core's thread, and a burst of changes writes only the last.
final class Keeper: Sendable {
  static let perValue = 256 * 1024
  static let perApp = 1024 * 1024
  private let folder: URL
  private let names: Set<String>
  /// What was kept when the app started, read before the core's first values replace it.
  private let first: [String: String]
  private let state: OSAllocatedUnfairLock<(sizes: [String: Int], pending: [String: String])>
  private let queue = DispatchQueue(label: "tscore.kept", qos: .utility)

  init(folder: URL, names: Set<String>) {
    self.folder = folder
    self.names = names
    var first: [String: String] = [:]
    for name in names { first[name] = try? String(contentsOf: folder.appending(path: name), encoding: .utf8) }
    self.first = first
    state = OSAllocatedUnfairLock(initialState: (first.mapValues { $0.utf8.count }, [:]))
  }

  func read(_ name: String) -> String? {
    first[name]
  }

  func write(_ name: String, _ value: String) {
    guard names.contains(name) else { return }
    let idle = state.withLock { state in
      defer { state.pending[name] = value }
      return state.pending.isEmpty
    }
    if idle { queue.async { self.flush() } }
  }

  /// Saves what's waiting now, before returning.
  func save() {
    queue.sync(execute: flush)
  }

  /// A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped.
  private func flush() {
    let pending = state.withLock { state in
      defer { state.pending = [:] }
      return state.pending
    }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for (name, value) in pending {
      let file = folder.appending(path: name)
      let size = value.utf8.count
      let fits = state.withLock { size <= Keeper.perValue && $0.sizes.filter { $0.key != name }.values.reduce(size, +) <= Keeper.perApp }
      if fits {
        try? Data(value.utf8).write(to: file, options: .atomic)
      } else {
        try? FileManager.default.removeItem(at: file)
      }
      state.withLock { $0.sizes[name] = fits ? size : 0 }
    }
  }
}
