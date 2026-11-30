import Foundation
import os

/// Things that happen once each, as an AsyncSequence. Each loop gets every event sent after it starts.
public final class CoreEvents<Element: Decodable & Sendable>: AsyncSequence, Sendable {
  private let listeners = OSAllocatedUnfairLock(initialState: [UUID: AsyncStream<Element>.Continuation]())

  public init() {}

  public func makeAsyncIterator() -> AsyncStream<Element>.Iterator {
    let (stream, continuation) = AsyncStream<Element>.makeStream()
    let id = UUID()
    listeners.withLock { $0[id] = continuation }
    continuation.onTermination = { [weak self] _ in _ = self?.listeners.withLock { $0.removeValue(forKey: id) } }
    return stream.makeAsyncIterator()
  }

  public func send(_ json: String) throws {
    let value = try Engine.decode(Element.self, json)
    for listener in listeners.withLock({ Array($0.values) }) { listener.yield(value) }
  }
}
