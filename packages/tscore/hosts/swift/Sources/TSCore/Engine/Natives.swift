extension Engine {
  /// Registers the app's implementation of a native interface the core calls, by the id it passed to native().
  public func provide(_ interface: String, _ handler: @escaping NativeHandler) {
    lock.withLock { providers[interface] = handler }
  }

  /// Runs a native method off the core's thread and answers with its value, or each value of its stream.
  func native(_ message: Outgoing) {
    let id = message.id ?? 0
    let interface = message.name ?? ""
    let method = message.method ?? ""
    // This core's, not the engine's: a reload may have started while this turn runs.
    let generation = io.generation
    guard let provider = lock.withLock({ providers[interface] }) else {
      if id != 0 { refuse(id, code: "invalid", message: "The app hasn't provided \(interface); pass an implementation when it makes the core", generation: generation) }
      return log.error("the app hasn't provided the native interface \(interface, privacy: .public)")
    }
    // Made under the lock, so the task can't finish and remove itself before it's added.
    lock.withLock {
      let task = Task { [self] in
        await callNative(provider, interface, method, message.args ?? "[]", id: id, generation: generation)
        // A reloaded core reuses ids, so an older core's task leaves the new one's entry alone.
        if id != 0 { lock.withLock { if self.generation == generation { nativeTasks.removeValue(forKey: id) } } }
      }
      if id != 0 { nativeTasks[id] = task }
    }
  }

  private func callNative(_ provider: NativeHandler, _ interface: String, _ method: String, _ args: String, id: Int, generation: Int) async {
    do {
      var arguments = try NativeArguments(args)
      let result = try await provider(method, &arguments)
      guard id != 0 else { return }
      switch result {
      case .value(let value): answer(id, ok: true, value: value, generation: generation)
      case .none: answer(id, ok: true, value: "null", generation: generation)
      case .stream(let values):
        for try await value in values { answer(id, ok: true, value: value, more: true, generation: generation) }
        answer(id, ok: true, value: "", generation: generation)
      }
    } catch let error as CoreError {
      if id != 0 { refuse(id, code: error.code, message: error.message, generation: generation) }
    } catch is CancellationError {
      if id != 0 { answer(id, ok: true, value: "", generation: generation) }
    } catch {
      if id != 0 { refuse(id, code: "error", message: String(describing: error), generation: generation) }
      else { log.error("\(interface, privacy: .public).\(method, privacy: .public) failed: \(String(describing: error), privacy: .public)") }
    }
  }
}
