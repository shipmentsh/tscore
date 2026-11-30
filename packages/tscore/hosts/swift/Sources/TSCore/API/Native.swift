import Foundation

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
