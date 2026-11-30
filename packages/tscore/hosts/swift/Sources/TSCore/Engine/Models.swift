extension Engine {
  public enum ValueKind: Sendable { case state, event }
  /// Gets each changed value and event of one model (0 is the core's own), on the main thread, with the echo of the input that made it.
  public typealias Listener = @MainActor @Sendable (_ kind: ValueKind, _ name: String, _ value: String, _ echo: Int) -> Void

  /// Follows the values and events of the core (model 0) or of a screen model.
  public func listen(_ model: Int, _ listener: @escaping Listener) {
    lock.withLock { listeners[model] = listener }
  }

  /// Opens a screen model and gives its id at once. Listen to it in the same main-thread turn to get its first values.
  public func open(_ model: String, _ arguments: String) -> Int {
    let id = lock.withLock {
      lastModel += 1
      opened[lastModel] = (model, arguments, [:])
      return lastModel
    }
    post(json(OpenMessage(id: -1, open: model, model: id, args: arguments)))
    return id
  }

  /// The screen closed: the core stops its model's values.
  public func release(_ model: Int) {
    lock.withLock {
      listeners[model] = nil
      opened[model] = nil
    }
    post("{\"id\":-1,\"release\":\(model)}")
  }

  /// Sends an input's new value and gives the number its echo will carry.
  public func setInput(_ name: String, _ value: some Encodable, model: Int = 0) -> Int {
    let encoded = json(value)
    let seq = lock.withLock {
      lastSeq += 1
      opened[model]?.inputs[name] = encoded
      return lastSeq
    }
    post(json(InputMessage(id: -1, input: name, model: model, value: encoded, seq: seq)), kept: model == 0)
    return seq
  }

  /// The last value of a state marked keep, written on an earlier run, for the first screen before the core is ready.
  public func kept<T: Decodable>(_ name: String, as type: T.Type) -> T? {
    keeper.read(name).flatMap { try? Engine.decode(type, $0) }
  }

  public func report(_ error: any Error, about value: String) {
    log.error("\(value, privacy: .public) couldn't be read: \(String(describing: error), privacy: .public)")
  }
}
