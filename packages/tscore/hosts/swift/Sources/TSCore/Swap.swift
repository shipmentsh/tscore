#if DEBUG
import Foundation
import Observation

/// SwiftUI views that tscore dev swaps while the app runs. The libraries it loads use this; apps don't.
@MainActor public enum Swap {
  @Observable final class Saves { var count = 0 }
  private static let saves = Saves()

  /// Called in each view's body, so a swap draws it again with its state kept.
  public static func follow() {
    _ = saves.count
  }

  /// The libraries tscore dev put in the app as it opened it, loaded before any view draws.
  static func loadBuilt() {
    let folder = Bundle.main.resourcePath! + "/tscore"
    let files = (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []
    for file in files.sorted(by: { $0.compare($1, options: .numeric) == .orderedAscending }) {
      _ = dlopen("\(folder)/\(file)", RTLD_NOW | RTLD_LOCAL)
    }
  }

  /// Loads a library of dynamic replacements and has every view drawn again. Gives what went wrong.
  static func load(_ path: String) -> String? {
    guard dlopen(path, RTLD_NOW | RTLD_LOCAL) != nil else { return String(cString: dlerror()) }
    saves.count += 1
    return nil
  }
}
#endif
