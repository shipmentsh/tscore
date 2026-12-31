package sh.shipment.tscore

import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.Duration
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json

/** Runs a compiled core on one thread of its own. Every call into the core happens there; I/O goes to the handlers. */
class Engine(
  val name: String,
  grants: List<String>,
  val handlers: Handlers,
  library: CoreLibrary,
  private val budgets: Map<String, Long> = emptyMap(),
  kept: List<String> = emptyList(),
) {
  /** Gets each changed value and event of one model (0 is the core's own) on the core's thread, with the echo of the input that made it. */
  fun interface Listener {
    fun receive(name: String, value: String, echo: Int)
  }

  internal val grants = Grants(grants)
  internal val tag = "tscore.$name"
  @Volatile internal var library = library
  internal val inbox = LinkedBlockingDeque<Inbound>()
  internal val calls = ConcurrentHashMap<Int, Waiting>()
  private val lastCall = AtomicInteger()
  private val lastModel = AtomicInteger()
  private val lastSeq = AtomicInteger()
  internal val listeners = ConcurrentHashMap<Int, Listener>()
  @Volatile internal var follower: ((FollowedScreen) -> Unit)? = null
  internal val providers = ConcurrentHashMap<String, NativeHandler>()
  internal val nativeJobs = ConcurrentHashMap<Int, Job>()
  internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  internal val keeper = Keeper(File(handlers.storage, "tscore/$name/kept"), kept.toSet(), scope)
  internal var io = IO(this, 0)
  private val previewing get() = library === PreviewLibrary
  internal var thread: Thread? = null

  /** Held while the inbox or what a new core is told changes, so a core gets each once. */
  internal val gate = Any()

  /** Opened when the core's thread is to stop. */
  internal var stopping = CountDownLatch(1)

  /** The compiled core is a stand-in with nothing in it: the core runs in tscore dev. */
  internal var standIn = false

  /** The last successful call of each function marked replay, in the order they were made, to make again in a reloaded core. */
  internal val replays = LinkedHashMap<String, String>()
  internal var active: Boolean? = null
  internal var online: Boolean? = null

  /** Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped. */
  @Volatile internal var generation = 0

  /** The core's own state values and the open models, so a dev reload can hand them to the new core. */
  internal val states = ConcurrentHashMap<String, String>()
  internal val opened = ConcurrentHashMap<Int, Opened>()

  /** Debug builds: the project's reload folder, a digest of the core's API, and one of each export, so `tscore dev` runs and reloads only a core built for this app. */
  class Dev(val folder: String, val api: String, val parts: Map<String, String>)

  var dev: Dev? = null

  /** The one thread for timers and the watchdog. */
  internal val timers: ScheduledExecutorService by lazy { Executors.newSingleThreadScheduledExecutor { Thread(it, "$name timers").apply { isDaemon = true } } }

  /** A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be. */
  @Volatile var turnBudgetMs = 100L

  /** Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck. */
  @Volatile var stuckAfterMs = 10000L

  @Volatile internal var turnStarted = 0L

  /** Whether a check for stuck calls is scheduled. Guarded by watch. */
  internal var watching = false
  internal val watch = Any()

  /** Starts the core's thread, with the listener for the core's own values. */
  fun start(listener: Listener) {
    check(running.add(name)) { "A core named $name is already running: make it once per process, in your Application" }
    listeners[0] = listener
    val debug = dev?.takeIf { handlers.context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 }
    post(wire.encodeToString(news()))
    if (debug == null) startThread() else Thread({ follow(debug) }, "$name dev").apply { isDaemon = true }.start()
    Handler(Looper.getMainLooper()).post { watchSystem() }
    if (debug != null) serveControl(debug)
  }

  /** Calls an exported function, or a screen model's action, with its arguments as a JSON array, and returns its JSON result. */
  suspend fun call(function: String, arguments: String, model: Int = 0): String {
    if (previewing) throw CoreError("cancelled", "a preview has no core")
    val id = lastCall.incrementAndGet()
    val reply = CompletableDeferred<String>()
    val message = wire.encodeToString(CallMessage(id, function, model.takeIf { it != 0 }, arguments))
    try {
      synchronized(gate) {
        calls[id] = Waiting(function, arguments, reply)
        post(message, budgets[function], call = id, kept = true)
      }
      return reply.await()
    } finally {
      calls.remove(id)
    }
  }

  /** Opens a screen model, whose values go to the listener, and gives its id. */
  fun open(model: String, arguments: String, listener: Listener): Int {
    val id = lastModel.incrementAndGet()
    listeners[id] = listener
    synchronized(gate) {
      opened[id] = Opened(model, arguments)
      post(wire.encodeToString(OpenMessage(-1, model, id, arguments)))
    }
    return id
  }

  /** The screen closed: the core stops its model's values. */
  fun release(model: Int) {
    listeners.remove(model)
    opened.remove(model)
    post("""{"id":-1,"release":$model}""")
  }

  /** Sends an input's new value as JSON and gives the number its echo will carry. */
  fun setInput(name: String, value: String, model: Int = 0): Int {
    val seq = lastSeq.incrementAndGet()
    synchronized(gate) {
      opened[model]?.inputs?.set(name, value)
      post(wire.encodeToString(InputMessage(-1, name, model, value, seq)), kept = model == 0)
    }
    return seq
  }

  /** Registers the app's implementation of a native interface the core calls, by the id it passed to native(). */
  fun provide(native: String, handler: NativeHandler) {
    providers[native] = handler
  }

  /** Wakes the core for a background task the app scheduled (WorkManager), and fails as timeout if it isn't done in time. */
  suspend fun runBackground(task: String, within: Duration) {
    try {
      withTimeout(within) { call("tscore.background", arguments(encode(task))) }
    } catch (_: TimeoutCancellationException) {
      throw CoreError("timeout", "$task didn't finish within $within")
    }
  }

  /** The last value of a state marked keep, written on an earlier run, for the first screen before the core is ready. */
  fun keptValue(name: String): String? = keeper.read(name)

  fun report(error: Exception, about: String) {
    Log.e(tag, "$about couldn't be read", error)
  }

  /** Answers a request the core of that generation made, or no one after a reload. More answers may follow when `more` is true. */
  internal fun answer(id: Int, ok: Boolean, value: String, more: Boolean = false, generation: Int? = null) {
    post(wire.encodeToString(AnswerMessage(id, ok, value, if (more) true else null)), generation = generation)
  }

  internal fun refuse(id: Int, code: String, message: String, generation: Int? = null) {
    answer(id, false, wire.encodeToString(Refusal(code, message)), generation = generation)
  }

  /** Checked under the gate, so a reload can't land between the check and the put. */
  internal fun post(message: String, budget: Long? = null, call: Int? = null, kept: Boolean = false, generation: Int? = null) {
    if (previewing) return
    synchronized(gate) {
      if (generation != null && generation != this.generation) return
      inbox.put(Inbound.ToCore(message, budget ?: turnBudgetMs, call, kept))
    }
  }

  companion object {
    internal const val SHELL_UID = 2000
    internal const val ROOT_UID = 0
    private val running = ConcurrentHashMap.newKeySet<String>()

    /** An engine with no core, for Compose previews: it never starts, and calls fail as cancelled, which isn't shown as a failure. */
    fun preview(): Engine = Engine("preview", emptyList(), Handlers.preview, PreviewLibrary)

    private object PreviewLibrary : CoreLibrary {
      override fun start() = ByteArray(0)

      override fun receive(message: ByteArray) = ByteArray(0)
    }

    /** Values: read strictly, so a missing field, a wrong type or an unknown field fails with its path. */
    val json = Json {
      explicitNulls = false
    }

    inline fun <reified T> encode(value: T): String = json.encodeToString(value)

    inline fun <reified T> decode(value: String): T = json.decodeFromString(value)

    /** A JSON array of values that are JSON already. */
    fun arguments(vararg values: String): String = values.joinToString(",", "[", "]")
  }
}

internal class Waiting(val function: String, val arguments: String, val reply: CompletableDeferred<String>)

/** What the core's thread handles next. */
internal sealed interface Inbound {
  /** A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again. */
  class ToCore(val message: String, val budget: Long, val call: Int? = null, val kept: Boolean = false) : Inbound

  /** A turn's lines from a core running in tscore dev. */
  class FromCore(val lines: List<String>) : Inbound

  object Stop : Inbound
}

internal class Opened(val model: String, val arguments: String, val inputs: MutableMap<String, String> = ConcurrentHashMap())
