import Foundation

extension Engine {
  /// Dev builds: runs the core in tscore dev while it's running, and the compiled one when it
  /// isn't as the app starts. api is the exports this build was made with, which the core there must have.
  @MainActor public func start(dev folder: String, api: [String: String]) {
    #if DEBUG
    Swap.loadBuilt()
    #endif
    io = IO(engine: self, generation: 0)
    watchSystem()
    let thread = Thread { [self] in follow(folder, api) }
    thread.name = "\(name) dev"
    thread.start()
  }

  private func follow(_ folder: String, _ api: [String: String]) {
    let cable = Cable.port(name).map { Cable(port: $0, folder: folder, ports: grants.localPorts) }
    let app = DevCore.App(name: name, folder: folder, api: api, cable: cable)
    var core = DevCore(app, log: log, within: 1)
    if core == nil { startThread() }
    while true {
      while core == nil {
        Thread.sleep(forTimeInterval: 0.5)
        core = DevCore(app, log: log)
      }
      let running = core!
      suspend()
      resume(running.library)
      let generation = lock.withLock { self.generation }
      running.read { lines in
        lock.withLock {
          guard self.generation == generation else { return }
          inbox.append(.fromCore(lines))
          lock.signal()
        }
      }
      suspend()
      core = DevCore(app, log: log)
      if core == nil { log.notice("tscore dev stopped: waiting for it") }
    }
  }

  /// Loads views tscore dev has swapped, and tells it how that went.
  func swap(_ path: String) {
    #if DEBUG
    Task { @MainActor in post(json(["swapped": Swap.load(path) ?? ""])) }
    #endif
  }
}
