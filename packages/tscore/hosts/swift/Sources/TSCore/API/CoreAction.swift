import Observation

/// An exported function or a screen model's action. The generated subclass is called like a function, and SwiftUI follows
/// whether it's running and how its last call failed.
@MainActor @Observable
open class CoreAction {
  public private(set) var pending = false
  /// The last call's failure, cleared when a call succeeds. A call a newer one replaced isn't a failure.
  public private(set) var failure: CoreError?
  @ObservationIgnored private var running = 0
  @ObservationIgnored private let engine: Engine
  @ObservationIgnored private let model: ModelHandle?

  public init(_ engine: Engine, _ model: ModelHandle?) {
    self.engine = engine
    self.model = model
  }

  /// For the generated subclass: calls the function and gives its JSON result.
  @discardableResult
  public func perform(_ function: String, _ arguments: String) async throws -> String {
    running += 1
    pending = true
    defer {
      running -= 1
      pending = running > 0
    }
    do {
      let value = try await engine.call(function, arguments, model: model?.id ?? 0)
      failure = nil
      return value
    } catch let error as CoreError {
      if error.code != "cancelled" { failure = error }
      throw error
    }
  }

  public func perform<T: Decodable>(_ function: String, _ arguments: String, as type: T.Type) async throws -> T {
    try Engine.decode(type, try await perform(function, arguments))
  }
}
