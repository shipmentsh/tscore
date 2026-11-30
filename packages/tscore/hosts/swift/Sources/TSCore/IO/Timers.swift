import Foundation

extension IO {
  func startTimer(_ id: Int, ms: Double) {
    // scheduler.yield(): the answer goes behind what's already waiting.
    if ms <= 0 { return answer(id, "") }
    let timer = DispatchSource.makeTimerSource(queue: timerQueue)
    timer.schedule(deadline: .now() + .microseconds(Int(ms * 1000)), leeway: .milliseconds(1))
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
