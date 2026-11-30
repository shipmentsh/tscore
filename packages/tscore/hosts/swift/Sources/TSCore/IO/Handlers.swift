import Foundation

/// What the app can hand the core's I/O, such as its own URLSession for proxies, pinning or logging.
public struct Handlers: Sendable {
  public var session: URLSession
  /// Where `app:/` paths and key-value files live. Defaults to Application Support.
  public var storage: URL

  public init(session: URLSession = .shared, storage: URL = URL.applicationSupportDirectory) {
    self.session = session
    self.storage = storage
  }
}
