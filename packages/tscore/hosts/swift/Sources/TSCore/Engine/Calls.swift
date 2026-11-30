extension Engine {
  /// Calls an exported function, or a screen model's action, with its arguments as a JSON array, and returns its JSON result.
  /// Cancelling the task fails the call as cancelled at once; the core still finishes it.
  public func call(_ function: String, _ arguments: String, model: Int = 0) async throws -> String {
    if previewing { throw CoreError(code: "cancelled", message: "a preview has no core") }
    let id = lock.withLock {
      lastCall += 1
      return lastCall
    }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let message = json(CallMessage(id: id, call: function, model: model == 0 ? nil : model, args: arguments))
        let cancelled = lock.withLock {
          if Task.isCancelled { return true }
          // With its message, so a reload sees both or neither.
          calls[id] = Waiting(continuation: continuation, function: function, arguments: arguments, started: .now)
          inbox.append(.toCore(message, budget: budgets[function] ?? turnBudget, call: id, kept: true))
          lock.signal()
          return false
        }
        if cancelled { continuation.resume(throwing: CoreError(code: "cancelled", message: "\(function) was cancelled")) }
      }
    } onCancel: {
      lock.withLock { calls.removeValue(forKey: id) }?.continuation.resume(throwing: CoreError(code: "cancelled", message: "\(function) was cancelled"))
    }
  }

  /// Wakes the core for a background task the app scheduled (BGTaskScheduler), and fails as timeout if it isn't done in time.
  public func runBackground(_ task: String, within: Duration) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
      group.addTask { _ = try await self.call("tscore.background", Engine.arguments(task)) }
      group.addTask {
        try await Task.sleep(for: within)
        throw CoreError(code: "timeout", message: "\(task) didn't finish within \(within)")
      }
      defer { group.cancelAll() }
      try await group.next()
    }
  }
}
