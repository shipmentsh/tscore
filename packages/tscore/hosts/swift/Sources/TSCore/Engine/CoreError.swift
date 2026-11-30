import Foundation

/// An error thrown in the core: its name, message, code and TypeScript stack.
public struct CoreError: LocalizedError, Sendable, Decodable {
  /// offline, timeout, refused, invalid, cancelled, reload, error, or the app's own code.
  public let code: String
  public let name: String
  public let message: String
  public let stack: String

  public var errorDescription: String? { message }
}

extension CoreError {
  /// For native implementations: fail a call with a code the core can tell apart, such as refused or cancelled.
  public init(code: String, message: String) {
    self.init(code: code, name: "CoreError", message: message, stack: "")
  }
}
