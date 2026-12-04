import Foundation

extension IO {
  func startTimer(_ id: Int, ms: Double) {
    // scheduler.yield(), or a delay that isn't a number: the answer goes behind what's already waiting.
    guard ms > 0 else { return answer(id, "") }
    // As browsers do, a delay past a signed 32-bit count of milliseconds fires at once.
    let delay = ms > 2147483647 ? 1 : ms
    let timer = DispatchSource.makeTimerSource(queue: timerQueue)
    timer.schedule(deadline: .now() + .microseconds(Int(delay * 1000)), leeway: .milliseconds(1))
    timer.setEventHandler { [self] in
      guard lock.withLock({ timers.removeValue(forKey: id) }) != nil else { return }
      answer(id, "")
    }
    lock.withLock { timers[id] = timer }
    timer.resume()
  }

  func cancelTimer(_ id: Int) {
    lock.withLock { timers.removeValue(forKey: id) }?.cancel()
  }
}
