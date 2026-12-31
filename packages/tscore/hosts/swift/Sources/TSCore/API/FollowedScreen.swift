import Foundation

/// A screen the app beside this one opened or closed, in `tscore dev --both`: the app goes there too.
public struct FollowedScreen: Sendable {
  /// The screen model's name, as the core exports it.
  public let name: String
  /// Its arguments, as a JSON array.
  public let arguments: String
  /// Whether it opened. It closed when this is false.
  public let opened: Bool

  /// One of its arguments, decoded, or nil when there's no such argument or it doesn't decode.
  public func argument<T: Decodable>(_ index: Int, as type: T.Type = T.self) -> T? {
    guard let all = try? JSONSerialization.jsonObject(with: Data(arguments.utf8)) as? [Any], all.indices.contains(index),
      let one = try? JSONSerialization.data(withJSONObject: all[index], options: .fragmentsAllowed)
    else { return nil }
    return try? Engine.decoder.decode(type, from: one)
  }
}

extension Engine {
  /// Calls the handler, on the main thread, with each screen the app beside this one opens or closes in `tscore dev --both`.
  public func followScreens(_ handler: @escaping @MainActor @Sendable (FollowedScreen) -> Void) {
    lock.withLock { follower = handler }
  }

  func followed(_ message: Outgoing) {
    guard let name = message.name else { return }
    delivery.append(.follow(FollowedScreen(name: name, arguments: message.args ?? "[]", opened: message.value != "close")))
  }
}
