import Foundation

extension Engine {
  /// A message from the core, on its thread inside receive or drain.
  func handle(_ data: Data) {
    let message: Outgoing
    do {
      message = try Engine.decoder.decode(Outgoing.self, from: data)
    } catch {
      log.fault("unreadable message from the core: \(String(describing: error), privacy: .public)")
      return refuseUnreadable(data, error)
    }
    switch message.op {
    case "reply", "fail": settle(message)
    case "state", "event": queue(message)
    case "native": native(message)
    case "standin": lock.withLock { standIn = true }
    case "swap": swap(message.path ?? "")
    case "follow": followed(message)
    case "native.stop": lock.withLock { nativeTasks.removeValue(forKey: message.target ?? 0) }?.cancel()
    default: io.handle(message)
    }
  }

  /// A request that didn't decode still gets an answer, so the core's promise doesn't wait forever.
  private func refuseUnreadable(_ data: Data, _ error: any Error) {
    guard let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let id = fields["id"] as? Int, id > 0,
      let op = fields["op"] as? String, !["reply", "fail", "state", "event"].contains(op)
    else { return }
    refuse(id, code: "invalid", message: "The host couldn't read the core's \(op) request: \(error)", generation: io.generation)
  }

  /// A call's reply or failure, handed to its caller when the turn ends.
  private func settle(_ message: Outgoing) {
    if message.id == -1, let failure = message.error { log.error("a call made again after the reload failed: \(failure.message, privacy: .public)") }
    guard let id = message.id, let waiting = lock.withLock({ calls.removeValue(forKey: id) }) else { return }
    if message.replay == true { remember(waiting) }
    log.debug("\(waiting.function, privacy: .public) answered in \(milliseconds(waiting.started.duration(to: .now)), privacy: .public) ms")
    if message.op == "reply" { return delivery.append(.reply(waiting.continuation, .success(message.value ?? "null"))) }
    let failure = message.error ?? CoreError(code: "error", name: "Error", message: "the core failed", stack: "")
    if !failure.stack.isEmpty && failure.code != "cancelled" { log.error("\(failure.stack, privacy: .public)") }
    delivery.append(.reply(waiting.continuation, .failure(failure)))
  }

  /// A call whose function is marked replay succeeded: a reloaded core gets it again.
  private func remember(_ call: Waiting) {
    lock.withLock {
      replays.removeAll { $0.function == call.function }
      replays.append((call.function, call.arguments))
    }
  }

  /// Holds a value or event until the turn ends. The core's own states are kept for a reload, and on disk when marked keep.
  private func queue(_ message: Outgoing) {
    guard let name = message.name, let value = message.value else { return }
    let model = message.model ?? 0
    if message.op == "state" && model == 0 {
      lock.withLock { states[name] = value }
      keeper.write(name, value)
    }
    delivery.append(.value(model: model, kind: message.op == "state" ? .state : .event, name: name, value: value, echo: message.echo ?? 0))
  }
}
