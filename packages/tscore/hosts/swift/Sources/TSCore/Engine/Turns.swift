import Foundation

extension Engine {
  func startThread() {
    let generation = lock.withLock {
      running = true
      return self.generation
    }
    let library = library
    let thread = Thread { [self] in run(library, generation) }
    thread.name = "\(name) core"
    thread.qualityOfService = .userInitiated
    thread.stackSize = 8 << 20
    thread.start()
  }

  /// The core's thread: hands the core what's in the inbox, in order, until another core takes its place.
  private func run(_ library: CoreLibrary, _ generation: Int) {
    connect(library)
    let started = ContinuousClock.now
    library.initialize()
    library.drain()
    deliver()
    if lock.withLock({ standIn }) { return park(generation) }
    log.info("ready in \(milliseconds(started.duration(to: .now)), privacy: .public) ms")
    while let item = next(generation) {
      switch item {
      case .toCore(let message, let budget, _, _): turn(message, budget, library)
      case .fromCore(let lines):
        lines.forEach(handle)
        deliver()
      }
    }
    stopped?.signal()
  }

  /// Has the core send its messages and panics to this engine.
  private func connect(_ library: CoreLibrary) {
    let context = Unmanaged.passUnretained(self).toOpaque()
    library.setPanicSink({ context, message, length, _ in
      guard let context, let message else { return }
      let text = String(decoding: UnsafeBufferPointer(start: message, count: length), as: UTF8.self)
      Unmanaged<Engine>.fromOpaque(context).takeUnretainedValue().log.fault("\(text, privacy: .public)")
    }, context)
    _ = library.setSend({ context, message, length in
      guard let context, let message else { return }
      // The bytes are read before send returns, so they aren't copied.
      Unmanaged<Engine>.fromOpaque(context).takeUnretainedValue().handle(Data(bytesNoCopy: UnsafeMutableRawPointer(mutating: message), count: length, deallocator: .none))
    }, context)
  }

  /// Waits for what the core handles next, and gives nothing once another core takes its place. One at a time, so what
  /// a reload finds in the inbox is everything this core hasn't started.
  private func next(_ generation: Int) -> Inbound? {
    lock.withLock {
      while inbox.isEmpty && self.generation == generation { lock.wait() }
      guard self.generation == generation else { return nil }
      return inbox.removeFirst()
    }
  }

  /// Hands the core one message and drains its jobs, with the watchdog armed.
  private func turn(_ message: String, _ budget: Duration, _ library: CoreLibrary) {
    let started = ContinuousClock.now
    lock.withLock {
      turnStarted = started
      if !watching {
        watching = true
        watchdog.schedule(deadline: .now() + seconds(stuckAfter))
      }
    }
    var message = message
    message.withUTF8 { library.receive($0.baseAddress, $0.count) }
    library.drain()
    lock.withLock { turnStarted = nil }
    deliver()
    let took = started.duration(to: .now)
    if took > budget { log.warning("a turn took \(milliseconds(took), privacy: .public) ms, past its \(milliseconds(budget), privacy: .public) ms budget, handling \(String(message.prefix(120)), privacy: .public)") }
  }

  /// A stand-in has nothing to run, so what's for the core waits here for tscore dev's.
  private func park(_ generation: Int) {
    log.notice("this build's core runs in tscore dev: waiting for it")
    lock.withLock { while self.generation == generation { lock.wait() } }
    stopped?.signal()
  }

  /// Hands the turn's values and replies to the main thread in one go, values first, so an action's caller sees what it changed.
  private func deliver() {
    guard !delivery.isEmpty else { return }
    let batch = delivery
    delivery = []
    DispatchQueue.main.async { [self] in
      let (listeners, follower) = lock.withLock { (self.listeners, self.follower) }
      MainActor.assumeIsolated {
        for item in batch {
          switch item {
          case .value(let model, let kind, let name, let value, let echo): listeners[model]?(kind, name, value, echo)
          case .reply(let continuation, let result): continuation.resume(with: result)
          case .follow(let screen): follower?(screen)
          }
        }
      }
    }
  }

  /// Armed only while turns run: fails the calls waiting on a turn that has run past stuckAfter, then checks each second.
  func checkStuck() {
    let stuck = lock.withLock { () -> [Int: Waiting] in
      guard let started = turnStarted else {
        watching = false
        return [:]
      }
      let ran = started.duration(to: .now)
      guard ran > stuckAfter else {
        watchdog.schedule(deadline: .now() + seconds(stuckAfter - ran))
        return [:]
      }
      watchdog.schedule(deadline: .now() + 1)
      defer { calls.removeAll() }
      return calls
    }
    guard !stuck.isEmpty else { return }
    log.error("a turn has run past \(self.stuckAfter, privacy: .public), so \(stuck.count, privacy: .public) waiting calls failed as timeout")
    for call in stuck.values { call.continuation.resume(throwing: CoreError(code: "timeout", message: "\(call.function) waited on a turn that ran past \(stuckAfter)")) }
  }
}

func seconds(_ duration: Duration) -> Double {
  Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
}

func milliseconds(_ duration: Duration) -> String {
  String(format: "%.2f", seconds(duration) * 1000)
}
