import Foundation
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

/// A screen model's place in the core. The model opens when something first reads it, so a SwiftUI view that's
/// made again and dropped doesn't open one, and it's released when the model goes.
@MainActor
public final class ModelHandle {
  private let engine: Engine
  private let name: String
  private let arguments: String
  private var opened = 0
  public var listener: Engine.Listener?

  public init(_ engine: Engine, _ name: String, _ arguments: String) {
    self.engine = engine
    self.name = name
    self.arguments = arguments
  }

  public var id: Int {
    if opened == 0 {
      opened = engine.open(name, arguments)
      if let listener { engine.listen(opened, listener) }
    }
    return opened
  }

  deinit {
    if opened != 0 { engine.release(opened) }
  }
}

/// An input's place in the echo rule: the core's echoes are already on screen, and its own changes wait until every edit is acknowledged.
public struct InputSync: Sendable {
  private var sent = 0
  private var acknowledged = 0

  public init() {}

  public mutating func send(_ seq: Int) {
    sent = seq
  }

  /// Whether a value from the core should replace the local one.
  public mutating func accepts(echo: Int) -> Bool {
    if echo > 0 {
      acknowledged = max(acknowledged, echo)
      return false
    }
    return acknowledged >= sent
  }
}

/// A native method's arguments, read in order as their types.
public struct NativeArguments: Sendable {
  private let values: [String]
  private var next = 0

  init(_ json: String) throws {
    guard let array = try JSONSerialization.jsonObject(with: Data(json.utf8), options: .fragmentsAllowed) as? [Any] else {
      throw CoreError(code: "invalid", message: "a native call's arguments aren't a list")
    }
    values = try array.map { String(decoding: try JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed), as: UTF8.self) }
  }

  public mutating func next<T: Decodable>(_ type: T.Type) throws -> T {
    defer { next += 1 }
    return try Engine.decode(type, next < values.count ? values[next] : "null")
  }
}

/// What a native method gives back: a value as JSON, nothing (a notice), or a stream of values as JSON.
public enum NativeResult: Sendable {
  case value(String)
  case none
  case stream(AsyncThrowingStream<String, any Error>)

  public static func encoding<T: Encodable & Sendable>(_ stream: AsyncThrowingStream<T, any Error>) -> NativeResult {
    .stream(AsyncThrowingStream { continuation in
      let task = Task {
        do {
          for try await value in stream { continuation.yield(json(value)) }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    })
  }
}

public typealias NativeHandler = @Sendable (_ method: String, _ arguments: inout NativeArguments) async throws -> NativeResult

extension CoreError {
  /// For native implementations: fail a call with a code the core can tell apart, such as refused or cancelled.
  public init(code: String, message: String) {
    self.init(code: code, name: "CoreError", message: message, stack: "")
  }
}

private struct AnyKey: CodingKey {
  let stringValue: String
  var intValue: Int? { nil }
  init(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

extension Engine {
  /// Fails when the JSON object has a field the type doesn't: a stray spread, or the types and the data drifting apart.
  public static func exactFields(_ decoder: any Decoder, _ fields: Set<String>) throws {
    let container = try decoder.container(keyedBy: AnyKey.self)
    for key in container.allKeys where !fields.contains(key.stringValue) {
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath + [key], debugDescription: "\(key.stringValue) isn't a field of this type"))
    }
  }
}
