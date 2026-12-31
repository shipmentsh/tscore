import Foundation
import Network
import os

/// Runs a compiled core on one thread of its own. Every call into the core happens there; I/O goes to the handlers.
public final class Engine: @unchecked Sendable {
  let name: String
  let grants: Grants
  let handlers: Handlers
  let log: Logger
  /// Where the core's `app:/` files, key-value files and kept values live.
  let folder: URL
  /// A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be.
  let turnBudget: Duration = .milliseconds(100)
  /// Functions that said they need longer turns, from the core's budgets export.
  let budgets: [String: Duration]
  /// Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck.
  let stuckAfter: Duration = .seconds(10)
  let keeper: Keeper
  let network = NWPathMonitor()
  let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "tscore.watchdog"))
  /// Held from suspending one core to starting the next, so two dev reloads can't interleave.
  let replacing = NSLock()
  private(set) var previewing = false

  // Guarded by lock.
  let lock = NSCondition()
  var inbox: [Inbound] = []
  var lastCall = 0
  var lastModel = 0
  var lastSeq = 0
  var calls: [Int: Waiting] = [:]
  var listeners: [Int: Listener] = [:]
  var follower: (@MainActor @Sendable (FollowedScreen) -> Void)?
  /// Open screen models and their inputs' last values, so a dev reload can open them again in the new core.
  var opened: [Int: (model: String, args: String, inputs: [String: String])] = [:]
  var providers: [String: NativeHandler] = [:]
  var nativeTasks: [Int: Task<Void, Never>] = [:]
  var turnStarted: ContinuousClock.Instant?
  var watching = false
  /// Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped.
  var generation = 0
  var stopped: DispatchSemaphore?
  /// Whether a thread runs the core. It doesn't between a dev core going and the next.
  var running = false
  /// The compiled core is a stand-in with nothing in it: the core runs in tscore dev.
  var standIn = false
  /// The last successful call of each function marked replay, in the order they were made, to make again in a reloaded core.
  var replays: [(function: String, arguments: String)] = []
  var active: Bool?
  var online: Bool?
  var states: [String: String] = [:]

  // Only on the core's thread, or while it's stopped for a reload.
  var library: CoreLibrary
  var io: IO!
  /// The current turn's values and replies, handed to the main thread together when the turn ends.
  var delivery: [Delivery] = []

  var system: [NSObjectProtocol] = []
  var reloads: (any DispatchSourceFileSystemObject)?
  /// The dev core loaded last, closed once the next one has replaced it.
  var reloaded: UnsafeMutableRawPointer?
  var control: NWListener?

  struct Waiting { let continuation: CheckedContinuation<String, any Error>; let function: String; let arguments: String; let started: ContinuousClock.Instant }
  /// What the core's thread handles next.
  enum Inbound {
    /// A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.
    case toCore(String, budget: Duration, call: Int?, kept: Bool)
    /// A turn's lines from a core running in tscore dev.
    case fromCore([Data])
  }
  enum Delivery: Sendable {
    case value(model: Int, kind: ValueKind, name: String, value: String, echo: Int)
    case reply(CheckedContinuation<String, any Error>, Result<String, CoreError>)
    case follow(FollowedScreen)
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
    folder = handlers.storage.appending(path: "tscore/\(name)")
    keeper = Keeper(folder: folder.appending(path: "kept"), names: Set(kept))
    log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "tscore", category: name)
    watchdog.setEventHandler { [weak self] in self?.checkStuck() }
    watchdog.schedule(deadline: .distantFuture)
    watchdog.resume()
  }

  public func start() {
    io = IO(engine: self, generation: 0)
    watchSystem()
    startThread()
  }

  /// Answers a request an earlier core of this generation made. More answers may follow when `more` is true.
  func answer(_ id: Int, ok: Bool, value: String, more: Bool = false, generation: Int) {
    post(json(AnswerMessage(id: id, ok: ok, value: value, more: more ? true : nil)), generation: generation)
  }

  func refuse(_ id: Int, code: String, message: String, generation: Int) {
    answer(id, ok: false, value: json(["code": code, "message": message]), generation: generation)
  }

  func post(_ message: String, budget: Duration? = nil, generation: Int? = nil, kept: Bool = false) {
    if previewing { return }
    lock.withLock {
      if let generation, generation != self.generation { return }
      inbox.append(.toCore(message, budget: budget ?? turnBudget, call: nil, kept: kept))
      lock.signal()
    }
  }
}
