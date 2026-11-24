import Foundation
import Network
import os
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public typealias CoreSend = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int) -> Void
public typealias CorePanicSink = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int, UInt64) -> Void

/// A compiled core's C functions. The generated Swift fills it in; apps don't.
public struct CoreLibrary: Sendable {
  let initialize: @Sendable () -> Void
  let drain: @Sendable () -> Void
  let receive: @Sendable (UnsafePointer<UInt8>?, Int) -> Void
  let setSend: @Sendable (CoreSend, UnsafeMutableRawPointer?) -> Int32
  let setPanicSink: @Sendable (CorePanicSink, UnsafeMutableRawPointer?) -> Void

  public init(
    initialize: @escaping @Sendable () -> Void,
    drain: @escaping @Sendable () -> Void,
    receive: @escaping @Sendable (UnsafePointer<UInt8>?, Int) -> Void,
    setSend: @escaping @Sendable (CoreSend, UnsafeMutableRawPointer?) -> Int32,
    setPanicSink: @escaping @Sendable (CorePanicSink, UnsafeMutableRawPointer?) -> Void
  ) {
    self.initialize = initialize
    self.drain = drain
    self.receive = receive
    self.setSend = setSend
    self.setPanicSink = setPanicSink
  }
}

/// An error thrown in the core: its name, message, code and TypeScript stack.
public struct CoreError: LocalizedError, Sendable, Decodable {
  /// offline, timeout, refused, invalid, cancelled, reload, error, or the app's own code.
  public let code: String
  public let name: String
  public let message: String
  public let stack: String

  public var errorDescription: String? { message }
}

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

/// Runs a compiled core on one thread of its own. Every call into the core happens there; I/O goes to the handlers.
public final class Engine: @unchecked Sendable {
  public enum ValueKind: Sendable { case state, event }
  /// Gets each changed value and event of one model (0 is the core's own), on the main thread, with the echo of the input that made it.
  public typealias Listener = @MainActor @Sendable (_ kind: ValueKind, _ name: String, _ value: String, _ echo: Int) -> Void

  let name: String
  let grants: Grants
  let handlers: Handlers
  let log: Logger
  /// A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be.
  private let turnBudget: Duration = .milliseconds(100)
  /// Functions that said they need longer turns, from the core's budgets export.
  private let budgets: [String: Duration]
  /// Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck.
  private let stuckAfter: Duration = .seconds(10)
  private let keeper: Keeper
  private let network = NWPathMonitor()
  private let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "tscore.watchdog"))
  private var previewing = false

  // Guarded by lock.
  private let lock = NSCondition()
  private var inbox: [Inbound] = []
  private var lastCall = 0
  private var lastModel = 0
  private var lastSeq = 0
  private var calls: [Int: Waiting] = [:]
  private var listeners: [Int: Listener] = [:]
  /// Open screen models and their inputs' last values, so a dev reload can open them again in the new core.
  private var opened: [Int: (model: String, args: String, inputs: [String: String])] = [:]
  private var providers: [String: NativeHandler] = [:]
  private var nativeTasks: [Int: Task<Void, Never>] = [:]
  private var turnStarted: ContinuousClock.Instant?
  private var watching = false
  /// Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped.
  private var generation = 0
  private var stopped: DispatchSemaphore?
  /// Whether a thread runs the core. It doesn't between a dev core going and the next.
  private var running = false
  /// The compiled core is a stand-in with nothing in it: the core runs in tscore dev.
  private var standIn = false
  /// The last successful call of each function marked replay, in the order they were made, to make again in a reloaded core.
  private var replays: [(function: String, arguments: String)] = []
  private var active: Bool?
  private var online: Bool?
  private var states: [String: String] = [:]

  // Only on the core's thread, or while it's stopped for a reload.
  private var library: CoreLibrary
  private var io: IO!
  /// The current turn's values and replies, handed to the main thread together when the turn ends.
  private var delivery: [Delivery] = []

  private var system: [NSObjectProtocol] = []
  private var reloads: (any DispatchSourceFileSystemObject)?
  /// The dev core loaded last, closed once the next one has replaced it.
  private var reloaded: UnsafeMutableRawPointer?
  private var control: NWListener?

  private struct Waiting { let continuation: CheckedContinuation<String, any Error>; let function: String; let arguments: String; let started: ContinuousClock.Instant }
  /// What the core's thread handles next.
  private enum Inbound {
    /// A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.
    case toCore(String, budget: Duration, call: Int?, kept: Bool)
    /// A turn's lines from a core running in tscore dev.
    case fromCore([Data])
  }
  private enum Delivery: Sendable {
    case value(model: Int, kind: ValueKind, name: String, value: String, echo: Int)
    case reply(CheckedContinuation<String, any Error>, Result<String, CoreError>)
  }

  /// An engine with no core, for SwiftUI previews: it never starts, and calls fail as cancelled, which isn't shown as a failure.
  public static func preview() -> Engine {
    let engine = Engine(name: "preview", grants: [], handlers: Handlers(), library: CoreLibrary(initialize: {}, drain: {}, receive: { _, _ in }, setSend: { _, _ in 0 }, setPanicSink: { _, _ in }))
    engine.previewing = true
    return engine
  }

  public init(name: String, grants: [String], handlers: Handlers, library: CoreLibrary, budgets: [String: Int] = [:], kept: [String] = []) {
    self.name = name
    self.grants = Grants(grants)
    self.handlers = handlers
    self.library = library
    self.budgets = budgets.mapValues { .milliseconds($0) }
    keeper = Keeper(folder: handlers.storage.appending(path: "tscore/\(name)/kept"), names: Set(kept))
    log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "tscore", category: name)
    watchdog.setEventHandler { [weak self] in self?.checkStuck() }
    watchdog.schedule(deadline: .distantFuture)
    watchdog.resume()
  }

  public func start() {
    io = IO(engine: self, generation: 0)
    startThread()
    watchSystem()
  }

  private func startThread() {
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

  /// Registers the app's implementation of a native interface the core calls, by the id it passed to native().
  public func provide(_ interface: String, _ handler: @escaping NativeHandler) {
    lock.withLock { providers[interface] = handler }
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

  /// The last value of a state marked keep, written on an earlier run, for the first screen before the core is ready.
  public func kept<T: Decodable>(_ name: String, as type: T.Type) -> T? {
    keeper.read(name).flatMap { try? Engine.decode(type, $0) }
  }

  public static func arguments(_ values: any Encodable...) -> String {
    "[\(values.map { json($0) }.joined(separator: ","))]"
  }

  public static func encode(_ value: some Encodable) -> String {
    json(value)
  }

  public static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try decoder.decode(type, from: Data(json.utf8))
  }

  public func report(_ error: any Error, about value: String) {
    log.error("\(value, privacy: .public) couldn't be read: \(String(describing: error), privacy: .public)")
  }

  /// Answers a request an earlier core of this generation made. More answers may follow when `more` is true.
  func answer(_ id: Int, ok: Bool, value: String, more: Bool = false, generation: Int) {
    post(json(AnswerMessage(id: id, ok: ok, value: value, more: more ? true : nil)), generation: generation)
  }

  func refuse(_ id: Int, code: String, message: String, generation: Int) {
    answer(id, ok: false, value: json(["code": code, "message": message]), generation: generation)
  }

  private func post(_ message: String, budget: Duration? = nil, generation: Int? = nil, kept: Bool = false) {
    if previewing { return }
    lock.withLock {
      if let generation, generation != self.generation { return }
      inbox.append(.toCore(message, budget: budget ?? turnBudget, call: nil, kept: kept))
      lock.signal()
    }
  }

  private func run(_ library: CoreLibrary, _ generation: Int) {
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
    let started = ContinuousClock.now
    library.initialize()
    library.drain()
    deliver()
    if lock.withLock({ standIn }) { return park(generation) }
    log.info("ready in \(milliseconds(started.duration(to: .now)), privacy: .public) ms")
    while true {
      lock.lock()
      while inbox.isEmpty && self.generation == generation { lock.wait() }
      if self.generation != generation {
        lock.unlock()
        stopped?.signal()
        return
      }
      let batch = inbox
      inbox = []
      lock.unlock()
      for item in batch {
        guard case .toCore(var message, let budget, _, _) = item else {
          if case .fromCore(let lines) = item { lines.forEach(handle) }
          deliver()
          continue
        }
        let started = ContinuousClock.now
        lock.withLock {
          turnStarted = started
          if !watching {
            watching = true
            watchdog.schedule(deadline: .now() + seconds(stuckAfter))
          }
        }
        message.withUTF8 { library.receive($0.baseAddress, $0.count) }
        library.drain()
        lock.withLock { turnStarted = nil }
        deliver()
        let took = started.duration(to: .now)
        if took > budget { log.warning("a turn took \(milliseconds(took), privacy: .public) ms, past its \(milliseconds(budget), privacy: .public) ms budget, handling \(String(message.prefix(120)), privacy: .public)") }
      }
    }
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
      let listeners = lock.withLock { self.listeners }
      MainActor.assumeIsolated {
        for item in batch {
          switch item {
          case .value(let model, let kind, let name, let value, let echo): listeners[model]?(kind, name, value, echo)
          case .reply(let continuation, let result): continuation.resume(with: result)
          }
        }
      }
    }
  }

  // On the core's thread, inside receive or drain.
  private func handle(_ data: Data) {
    let message: Outgoing
    do {
      message = try Engine.decoder.decode(Outgoing.self, from: data)
    } catch {
      return log.fault("unreadable message from the core: \(String(describing: error), privacy: .public)")
    }
    switch message.op {
    case "reply", "fail":
      if message.id == -1, let failure = message.error { log.error("a call made again after the reload failed: \(failure.message, privacy: .public)") }
      guard let id = message.id, let waiting = lock.withLock({ calls.removeValue(forKey: id) }) else { return }
      if message.replay == true {
        lock.withLock {
          replays.removeAll { $0.function == waiting.function }
          replays.append((waiting.function, waiting.arguments))
        }
      }
      log.debug("\(waiting.function, privacy: .public) answered in \(milliseconds(waiting.started.duration(to: .now)), privacy: .public) ms")
      if message.op == "reply" { return delivery.append(.reply(waiting.continuation, .success(message.value ?? "null"))) }
      let failure = message.error.map { CoreError(code: $0.code, name: $0.name, message: $0.message, stack: $0.stack) }
        ?? CoreError(code: "error", name: "Error", message: "the core failed", stack: "")
      if !failure.stack.isEmpty && failure.code != "cancelled" { log.error("\(failure.stack, privacy: .public)") }
      delivery.append(.reply(waiting.continuation, .failure(failure)))
    case "state", "event":
      guard let name = message.name, let value = message.value else { return }
      let model = message.model ?? 0
      if message.op == "state" && model == 0 {
        lock.withLock { states[name] = value }
        keeper.write(name, value)
      }
      delivery.append(.value(model: model, kind: message.op == "state" ? .state : .event, name: name, value: value, echo: message.echo ?? 0))
    case "native":
      native(message)
    case "standin":
      lock.withLock { standIn = true }
    case "swap":
      swap(message.path ?? "")
    case "native.stop":
      lock.withLock { nativeTasks.removeValue(forKey: message.target ?? 0) }?.cancel()
    default:
      io.handle(message)
    }
  }
}

// MARK: Native interfaces

extension Engine {
  /// Runs a native method off the core's thread and answers with its value, or each value of its stream.
  private func native(_ message: Outgoing) {
    let id = message.id ?? 0
    let interface = message.name ?? ""
    let method = message.method ?? ""
    let generation = lock.withLock { self.generation }
    guard let provider = lock.withLock({ providers[interface] }) else {
      if id != 0 { refuse(id, code: "invalid", message: "The app hasn't provided \(interface); pass an implementation when it makes the core", generation: generation) }
      return log.error("the app hasn't provided the native interface \(interface, privacy: .public)")
    }
    // Made under the lock, so the task can't finish and remove itself before it's added.
    lock.withLock {
      let task = Task { [self] in
        await callNative(provider, interface, method, message.args ?? "[]", id: id, generation: generation)
        if id != 0 { _ = lock.withLock { nativeTasks.removeValue(forKey: id) } }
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

// MARK: The device and stuck turns

extension Engine {
  /// Tells the core when the app goes to the background and comes back, and when the network goes and comes back.
  /// Kept values are saved on the way out, as the app may not come back.
  private func watchSystem() {
    network.pathUpdateHandler = { [weak self] path in self?.tell(online: path.status == .satisfied) }
    network.start(queue: DispatchQueue(label: "tscore.network"))
    #if canImport(UIKit)
    let away = UIApplication.didEnterBackgroundNotification, back = UIApplication.willEnterForegroundNotification, quit = UIApplication.willTerminateNotification
    #elseif canImport(AppKit)
    let away = NSApplication.didHideNotification, back = NSApplication.didUnhideNotification, quit = NSApplication.willTerminateNotification
    #endif
    system = [away, back].map { notification in
      NotificationCenter.default.addObserver(forName: notification, object: nil, queue: nil) { [weak self] _ in
        if notification == away { self?.keeper.save() }
        self?.tell(active: notification == back)
      }
    }
    system.append(NotificationCenter.default.addObserver(forName: quit, object: nil, queue: nil) { [weak self] _ in self?.keeper.save() })
  }

  private func tell(active: Bool? = nil, online: Bool? = nil) {
    lock.withLock {
      self.active = active ?? self.active
      self.online = online ?? self.online
    }
    post(json(SystemMessage(id: -1, active: active, online: online)))
  }

  /// Armed only while turns run: fails the calls waiting on a turn that has run past stuckAfter, then checks each second.
  private func checkStuck() {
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

/// The values of states marked keep, as files, so the first screen and app extensions can draw them before the core is ready.
/// Writes happen off the core's thread, and a burst of changes writes only the last.
final class Keeper: Sendable {
  static let perValue = 256 * 1024
  static let perApp = 1024 * 1024
  private let folder: URL
  private let names: Set<String>
  /// What was kept when the app started, read before the core's first values replace it.
  private let first: [String: String]
  private let state: OSAllocatedUnfairLock<(sizes: [String: Int], pending: [String: String])>
  private let queue = DispatchQueue(label: "tscore.kept", qos: .utility)

  init(folder: URL, names: Set<String>) {
    self.folder = folder
    self.names = names
    var first: [String: String] = [:]
    for name in names { first[name] = try? String(contentsOf: folder.appending(path: name), encoding: .utf8) }
    self.first = first
    state = OSAllocatedUnfairLock(initialState: (first.mapValues { $0.utf8.count }, [:]))
  }

  func read(_ name: String) -> String? {
    first[name]
  }

  func write(_ name: String, _ value: String) {
    guard names.contains(name) else { return }
    let idle = state.withLock { state in
      defer { state.pending[name] = value }
      return state.pending.isEmpty
    }
    if idle { queue.async { self.flush() } }
  }

  /// Saves what's waiting now, before returning.
  func save() {
    queue.sync(execute: flush)
  }

  /// A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped.
  private func flush() {
    let pending = state.withLock { state in
      defer { state.pending = [:] }
      return state.pending
    }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for (name, value) in pending {
      let file = folder.appending(path: name)
      let size = value.utf8.count
      let fits = state.withLock { size <= Keeper.perValue && $0.sizes.filter { $0.key != name }.values.reduce(size, +) <= Keeper.perApp }
      if fits {
        try? Data(value.utf8).write(to: file, options: .atomic)
      } else {
        try? FileManager.default.removeItem(at: file)
      }
      state.withLock { $0.sizes[name] = fits ? size : 0 }
    }
  }
}

// MARK: Dev reload

extension Engine {
  /// Dev builds on the simulator and the Mac: answers `tscore state` and `tscore call` on a loopback port. The port comes
  /// from the core's name, so a sandboxed app needs only its incoming-connections entitlement; if it's taken, any port
  /// will do, written to the folder's control file. A sandboxed Mac app needs ENABLE_INCOMING_NETWORK_CONNECTIONS in Debug.
  public func serveControl(at folder: String, fixed: Bool = true) {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: fixed ? NWEndpoint.Port(rawValue: UInt16(47000 + Engine.hash(name) % 2000))! : .any)
    guard let listener = try? NWListener(using: parameters) else { return log.info("tscore state is off: no loopback port") }
    let queue = DispatchQueue(label: "tscore.control")
    listener.stateUpdateHandler = { [weak self, unowned listener] state in
      switch state {
      case .ready:
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? "\(listener.port?.rawValue ?? 0)".write(toFile: "\(folder)/control", atomically: true, encoding: .utf8)
      case .failed(let error):
        listener.cancel()
        if fixed { self?.serveControl(at: folder, fixed: false) } else { self?.log.info("tscore state is off: \(error.localizedDescription, privacy: .public)") }
      default: break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: queue)
      self?.answerControl(connection, Data())
    }
    listener.start(queue: queue)
    control = listener
  }

  /// FNV-1a, as tscore dev computes it.
  static func hash(_ name: String) -> UInt32 {
    name.utf8.reduce(2166136261) { ($0 ^ UInt32($1)) &* 16777619 }
  }

  private struct ControlRequest: Decodable { let call: String; let args: String?; let model: Int? }
  private struct ControlReply: Encodable { var ok = true; var value: String?; var code: String?; var message: String? }

  /// Reads one JSON line, calls the core with it, and answers with one JSON line.
  private func answerControl(_ connection: NWConnection, _ received: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
      guard let self else { return connection.cancel() }
      var buffer = received
      if let data { buffer.append(data) }
      guard let newline = buffer.firstIndex(of: 10) else {
        if complete || error != nil { connection.cancel() } else { answerControl(connection, buffer) }
        return
      }
      let line = Data(buffer[..<newline])
      Task {
        var out = Data(json(await self.controlReply(line)).utf8)
        out.append(10)
        connection.send(content: out, completion: .contentProcessed { _ in connection.cancel() })
      }
    }
  }

  private func controlReply(_ line: Data) async -> ControlReply {
    do {
      let request = try Engine.decoder.decode(ControlRequest.self, from: line)
      return ControlReply(value: try await call(request.call, request.args ?? "[]", model: request.model ?? 0))
    } catch let failure as CoreError {
      return ControlReply(ok: false, code: failure.code, message: failure.message)
    } catch {
      return ControlReply(ok: false, code: "invalid", message: "send one JSON line, like {\"call\":\"tscore.state\"}")
    }
  }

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
    reload(CoreLibrary(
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

  private func reload(_ next: CoreLibrary) {
    suspend()
    resume(next)
  }

  /// Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core.
  private func suspend() {
    let done = DispatchSemaphore(value: 0)
    let (had, natives, wasRunning) = lock.withLock {
      defer {
        running = false
        nativeTasks.removeAll()
      }
      stopped = done
      generation += 1
      inbox.removeAll { if case .toCore(_, _, _, let kept) = $0 { !kept } else { true } }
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
  private func resume(_ next: CoreLibrary) {
    library = next
    lock.withLock {
      io = IO(engine: self, generation: generation)
      var first = [json(RestoreMessage(id: 0, restore: states))]
      if active != nil || online != nil { first.append(json(SystemMessage(id: -1, active: active, online: online))) }
      first += replays.map { json(CallMessage(id: -1, call: $0.function, model: nil, args: $0.arguments)) }
      for (id, model) in opened.sorted(by: { $0.key < $1.key }) {
        first.append(json(OpenMessage(id: -1, open: model.model, model: id, args: model.args)))
        first += model.inputs.map { json(InputMessage(id: -1, input: $0.key, model: id, value: $0.value, seq: 0)) }
      }
      // What was posted meanwhile for an open model is in there already.
      inbox.removeAll { if case .toCore(_, _, _, let kept) = $0 { !kept } else { true } }
      inbox.insert(contentsOf: first.map { .toCore($0, budget: turnBudget, call: nil, kept: false) }, at: 0)
    }
    startThread()
  }
}

// MARK: A core in tscore dev

extension Engine {
  /// Loads views tscore dev has swapped, and tells it how that went.
  private func swap(_ path: String) {
    #if DEBUG
    Task { @MainActor in post(json(["swapped": Swap.load(path) ?? ""])) }
    #endif
  }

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
}

private struct RestoreMessage: Encodable { let id: Int; let restore: [String: String] }
private struct CallMessage: Encodable { let id: Int; let call: String; let model: Int?; let args: String }
private struct OpenMessage: Encodable { let id: Int; let open: String; let model: Int; let args: String }
private struct InputMessage: Encodable { let id: Int; let input: String; let model: Int; let value: String; let seq: Int }
private struct SystemMessage: Encodable { let id: Int; let active: Bool?; let online: Bool? }
private struct AnswerMessage: Encodable { let id: Int; let ok: Bool; let value: String; let more: Bool? }

extension Engine {
  /// Shared, since making a decoder costs more than most of the values it reads.
  static let decoder = JSONDecoder()
}

private let encoder = JSONEncoder()

func json(_ value: some Encodable) -> String {
  String(decoding: (try? encoder.encode(value)) ?? Data("null".utf8), as: UTF8.self)
}

func seconds(_ duration: Duration) -> Double {
  Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
}

func milliseconds(_ duration: Duration) -> String {
  String(format: "%.2f", seconds(duration) * 1000)
}

/// Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.
struct Outgoing: Decodable {
  struct Failure: Decodable { let name: String; let message: String; let code: String; let stack: String }

  let op: String
  let id: Int?
  let value: String?
  let name: String?
  let model: Int?
  let echo: Int?
  let args: String?
  let error: Failure?
  let ms: Double?
  let target: Int?
  let url: String?
  let method: String?
  let headers: [[String]]?
  let body: String?
  let protocols: [String]?
  let socket: Int?
  let data: String?
  let code: Int?
  let reason: String?
  let path: String?
  let db: Int?
  let sql: String?
  let params: [SQLValue]?
  let level: String?
  let message: String?
  let replay: Bool?
}
