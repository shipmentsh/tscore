import Foundation

extension Engine {
  /// Dev builds on the simulator and the Mac: loads each core `tscore dev` builds into the folder, keeping state values.
  /// A sandboxed Mac app reads the folder only with a Debug entitlement, as the starter's Debug.entitlements gives it.
  public func watchReloads(at folder: String, api: String) {
    try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
    let descriptor = Darwin.open(folder, O_EVTONLY)
    guard descriptor >= 0 else { return log.info("dev reload is off: \(folder, privacy: .public) can't be read from here; a sandboxed Mac app needs the starter's Debug.entitlements") }
    let current = "\(folder)/current"
    var loaded = try? String(contentsOfFile: current, encoding: .utf8)
    let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: DispatchQueue(label: "tscore.reload"))
    source.setEventHandler { [weak self] in
      guard let self, let text = try? String(contentsOfFile: current, encoding: .utf8), text != loaded else { return }
      loaded = text
      let lines = text.split(separator: "\n", maxSplits: 1).map(String.init)
      guard lines.count == 2 else { return }
      guard lines[0] == api else { return log.error("the reloaded core's API differs from this build's: build the app again to use it") }
      load(lines[1])
    }
    source.setCancelHandler { close(descriptor) }
    source.resume()
    reloads = source
  }

  private func load(_ path: String) {
    guard let handle = dlopen(path, RTLD_NOW | RTLD_LOCAL) else { return log.error("the reloaded core couldn't load: \(String(cString: dlerror()), privacy: .public)") }
    func symbol<T>(_ suffix: String, _ type: T.Type) -> T? {
      dlsym(handle, "\(name)_\(suffix)").map { unsafeBitCast($0, to: type) }
    }
    typealias Plain = @convention(c) () -> Void
    typealias Receive = @convention(c) (UnsafePointer<UInt8>?, Int) -> Void
    typealias SetCallback = @convention(c) (UnsafePointer<CChar>?, Plain?, UnsafeMutableRawPointer?) -> Int32
    typealias SetPanicSink = @convention(c) (CorePanicSink?, UnsafeMutableRawPointer?) -> Void
    guard let initialize = symbol("init", Plain.self), let drain = symbol("drain", Plain.self), let receive = symbol("receive", Receive.self),
      let setCallback = symbol("set_callback", SetCallback.self), let setPanicSink = symbol("set_panic_sink", SetPanicSink.self)
    else { return log.error("the reloaded core is missing its functions") }
    replace(with: CoreLibrary(
      initialize: { initialize() },
      drain: { drain() },
      receive: { receive($0, $1) },
      setSend: { setCallback("send", unsafeBitCast($0, to: Plain.self), $1) },
      setPanicSink: { setPanicSink($0, $1) }))
    // The old core's thread has ended and nothing calls into it, so its code can go.
    if let previous = reloaded { dlclose(previous) }
    reloaded = handle
    log.info("reloaded the core")
  }

  /// Suspends the running core and, given one, starts the next, with no other reload in between.
  func replace(with next: CoreLibrary?) {
    replacing.withLock {
      suspend()
      if let next { resume(next) }
    }
  }

  /// Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core.
  func suspend() {
    let done = DispatchSemaphore(value: 0)
    let (had, natives, wasRunning) = lock.withLock {
      defer {
        running = false
        nativeTasks.removeAll()
      }
      stopped = done
      generation += 1
      keepWaiting()
      let waiting = Set(inbox.compactMap { if case .toCore(_, _, let call, _) = $0 { call } else { nil } })
      let had = calls.filter { !waiting.contains($0.key) }
      calls = calls.filter { waiting.contains($0.key) }
      lock.broadcast()
      return (had, nativeTasks, running)
    }
    if wasRunning { done.wait() }
    natives.values.forEach { $0.cancel() }
    for call in had.values { call.continuation.resume(throwing: CoreError(code: "reload", message: "The core reloaded during this call")) }
    io.stop()
  }

  /// Starts a core with what the last one had ahead of what's waiting: its state values, the device's news, the calls to
  /// make again and the open screen models.
  func resume(_ next: CoreLibrary) {
    library = next
    lock.withLock {
      standIn = false
      io = IO(engine: self, generation: generation)
      var first = [json(RestoreMessage(id: 0, restore: states)), json(Engine.news(active: active, online: online))]
      first += replays.map { json(CallMessage(id: -1, call: $0.function, model: nil, args: $0.arguments)) }
      for (id, model) in opened.sorted(by: { $0.key < $1.key }) {
        first.append(json(OpenMessage(id: -1, open: model.model, model: id, args: model.args)))
        first += model.inputs.map { json(InputMessage(id: -1, input: $0.key, model: id, value: $0.value, seq: 0)) }
      }
      // What was posted meanwhile for an open model is in there already.
      keepWaiting()
      inbox.insert(contentsOf: first.map { .toCore($0, budget: turnBudget, call: nil, kept: false) }, at: 0)
    }
    startThread()
  }

  /// Drops what the next core is told again. Under the lock.
  private func keepWaiting() {
    inbox.removeAll { if case .toCore(_, _, _, let kept) = $0 { !kept } else { true } }
  }
}
