package app.foundation.tscore

import android.content.pm.ApplicationInfo
import android.net.ConnectivityManager
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.Duration
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

/** A compiled core's native functions. The generated Kotlin implements it; apps don't. Each returns what the core sent during that turn. */
interface CoreLibrary {
  fun start(): ByteArray

  fun receive(message: ByteArray): ByteArray
}

/** An error thrown in the core, or by a native implementation: its code, name, message and TypeScript stack. */
class CoreError(
  /** offline, timeout, refused, invalid, cancelled, error, or the app's own code. */
  val code: String,
  val name: String,
  override val message: String,
  val stack: String,
) : Exception(message) {
  constructor(code: String, message: String) : this(code, "CoreError", message, "")

  override fun toString() = "CoreError(code=$code, name=$name, message=$message, stack=$stack)"
}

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
  @Volatile private var library = library
  private val inbox = LinkedBlockingDeque<Inbound>()
  private val calls = ConcurrentHashMap<Int, Waiting>()
  private val lastCall = AtomicInteger()
  private val lastModel = AtomicInteger()
  private val lastSeq = AtomicInteger()
  private val listeners = ConcurrentHashMap<Int, Listener>()
  private val providers = ConcurrentHashMap<String, NativeHandler>()
  private val nativeJobs = ConcurrentHashMap<Int, Job>()
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private val keeper = Keeper(File(handlers.storage, "tscore/$name/kept"), kept.toSet(), scope)
  private var io = IO(this, 0)
  private val previewing get() = library === PreviewLibrary
  private var thread: Thread? = null

  /** Held while the inbox or what a new core is told changes, so a core gets each once. */
  private val gate = Any()

  /** Opened when the core's thread is to stop. */
  private var stopping = CountDownLatch(1)

  /** The compiled core is a stand-in with nothing in it: the core runs in tscore dev. */
  private var standIn = false

  /** The last successful call of each function marked replay, in the order they were made, to make again in a reloaded core. */
  private val replays = LinkedHashMap<String, String>()
  private var active: Boolean? = null
  private var online: Boolean? = null

  private class Waiting(val function: String, val arguments: String, val reply: CompletableDeferred<String>)

  /** What the core's thread handles next. */
  private sealed interface Inbound {
    /** A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again. */
    class ToCore(val message: String, val budget: Long, val call: Int? = null, val kept: Boolean = false) : Inbound

    /** A turn's lines from a core running in tscore dev. */
    class FromCore(val lines: List<String>) : Inbound

    object Stop : Inbound
  }

  /** Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped. */
  @Volatile internal var generation = 0

  /** The core's own state values and the open models, so a dev reload can hand them to the new core. */
  private val states = ConcurrentHashMap<String, String>()
  private val opened = ConcurrentHashMap<Int, Opened>()

  private class Opened(val model: String, val arguments: String, val inputs: MutableMap<String, String> = ConcurrentHashMap())

  /** Debug builds: the project's reload folder, a digest of the core's API, and one of each export, so `tscore dev` runs and reloads only a core built for this app. */
  class Dev(val folder: String, val api: String, val parts: Map<String, String>)

  var dev: Dev? = null

  /** The one thread for timers and the watchdog. */
  internal val timers: ScheduledExecutorService by lazy { Executors.newSingleThreadScheduledExecutor { Thread(it, "$name timers").apply { isDaemon = true } } }

  /** A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be. */
  @Volatile var turnBudgetMs = 100L

  /** Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck. */
  @Volatile var stuckAfterMs = 10000L

  @Volatile private var turnStarted = 0L

  /** Starts the core's thread, with the listener for the core's own values. */
  fun start(listener: Listener) {
    check(running.add(name)) { "A core named $name is already running: make it once per process, in your Application" }
    listeners[0] = listener
    val debug = dev?.takeIf { handlers.context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 }
    if (debug == null) startThread() else Thread({ follow(debug) }, "$name dev").apply { isDaemon = true }.start()
    timers.scheduleWithFixedDelay(::failStuckCalls, 1, 1, TimeUnit.SECONDS)
    Handler(Looper.getMainLooper()).post(::watchSystem)
    if (debug != null) serveControl(debug)
  }

  /** Calls an exported function, or a screen model's action, with its arguments as a JSON array, and returns its JSON result. */
  suspend fun call(function: String, arguments: String, model: Int = 0): String {
    if (previewing) throw CoreError("cancelled", "a preview has no core")
    val id = lastCall.incrementAndGet()
    val reply = CompletableDeferred<String>()
    val message = wire.encodeToString(CallMessage.serializer(), CallMessage(id, function, model.takeIf { it != 0 }, arguments))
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
      post(wire.encodeToString(OpenMessage.serializer(), OpenMessage(-1, model, id, arguments)))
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
      post(wire.encodeToString(InputMessage.serializer(), InputMessage(-1, name, model, value, seq)), kept = model == 0)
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

  /** Answers a request the core made. More answers may follow when `more` is true. */
  internal fun answer(id: Int, ok: Boolean, value: String, more: Boolean = false) {
    post(wire.encodeToString(AnswerMessage.serializer(), AnswerMessage(id, ok, value, if (more) true else null)))
  }

  internal fun refuse(id: Int, code: String, message: String) {
    answer(id, false, wire.encodeToString(Refusal.serializer(), Refusal(code, message)))
  }

  private fun post(message: String, budget: Long? = null, call: Int? = null, kept: Boolean = false) {
    if (previewing) return
    synchronized(gate) { inbox.put(Inbound.ToCore(message, budget ?: turnBudgetMs, call, kept)) }
  }

  private fun startThread() {
    val core = library
    val stop = CountDownLatch(1)
    stopping = stop
    thread = Thread(null, { run(core, stop) }, "$name core", 8L * 1024 * 1024).apply { start() }
  }

  private fun run(core: CoreLibrary, stop: CountDownLatch) {
    handleTurn(core.start())
    if (standIn) {
      // It has nothing to run, so what's for the core waits here for tscore dev's.
      Log.i(tag, "this build's core runs in tscore dev: waiting for it")
      return stop.await()
    }
    while (true) {
      val item = inbox.take()
      if (item is Inbound.FromCore) item.lines.forEach(::handle)
      if (item is Inbound.Stop) return
      if (item !is Inbound.ToCore) continue
      val (message, budget) = item.message to item.budget
      val started = SystemClock.elapsedRealtime()
      turnStarted = started
      val sent = core.receive(message.encodeToByteArray())
      turnStarted = 0
      val took = SystemClock.elapsedRealtime() - started
      if (took > budget) Log.w(tag, "a turn took $took ms, past its $budget ms budget, handling ${message.take(120)}")
      handleTurn(sent)
    }
  }

  /** Handles what the core sent during a turn: each message is a kind byte (0 sent, 1 panic), a 4-byte length and its bytes. */
  private fun handleTurn(sent: ByteArray) {
    var at = 0
    while (at + 5 <= sent.size) {
      val length = (sent[at + 1].toInt() and 0xff shl 24) or (sent[at + 2].toInt() and 0xff shl 16) or (sent[at + 3].toInt() and 0xff shl 8) or (sent[at + 4].toInt() and 0xff)
      val text = sent.decodeToString(at + 5, at + 5 + length)
      if (sent[at].toInt() == 1) Log.wtf(tag, text) else handle(text)
      at += 5 + length
    }
  }

  private fun handle(text: String) {
    val message = try {
      wire.decodeFromString(Outgoing.serializer(), text)
    } catch (error: Exception) {
      Log.wtf(tag, "unreadable message from the core", error)
      return
    }
    try {
      when (message.op) {
        "reply" -> reply(message)
        "fail" -> fail(message)
        "standin" -> standIn = true
        "state", "event" -> deliver(message)
        "native" -> native(message)
        "native.stop" -> nativeJobs.remove(message.target)?.cancel()
        "swap" -> swap(message)
        else -> io.handle(message)
      }
    } catch (error: Exception) {
      Log.e(tag, "couldn't handle ${message.op}", error)
      if (message.id > 0 && message.op != "reply" && message.op != "fail") refuse(message.id, "error", error.toString())
    }
  }

  /** Runs functions tscore dev has swapped, and tells it how that went. */
  private fun swap(message: Outgoing) {
    Handler(Looper.getMainLooper()).post {
      val failure = Swap.load(message.data ?: "", message.classes.orEmpty(), message.reset.orEmpty())
      var answered = false
      fun answer() {
        if (!answered) post(wire.encodeToString(Swapped.serializer(), Swapped(failure ?: "", Swap.thrown())))
        answered = true
      }
      // Once it's drawn, or soon when nothing is being drawn.
      Choreographer.getInstance().run { postFrameCallback { postFrameCallback { answer() } } }
      Handler(Looper.getMainLooper()).postDelayed(::answer, 500)
    }
  }

  private fun reply(message: Outgoing) {
    val call = calls.remove(message.id) ?: return
    if (message.replay == true) synchronized(gate) {
      replays.remove(call.function)
      replays[call.function] = call.arguments
    }
    call.reply.complete(message.value ?: "null")
  }

  private fun fail(message: Outgoing) {
    val error = message.error
    if (message.id == -1) Log.e(tag, "a call made again after the reload failed: ${error?.message}")
    val reply = calls.remove(message.id)?.reply ?: return
    val failure = if (error == null) CoreError("error", "Error", "the core failed", "")
      else CoreError(error.code, error.name, error.message, error.stack)
    if (failure.stack.isNotEmpty() && failure.code != "cancelled") Log.e(tag, failure.stack)
    reply.completeExceptionally(failure)
  }

  private fun deliver(message: Outgoing) {
    val name = message.name ?: return
    val value = message.value ?: return
    val model = message.model ?: 0
    if (message.op == "state" && model == 0) {
      states[name] = value
      keeper.write(name, value)
    }
    listeners[model]?.receive(name, value, message.echo ?: 0)
  }

  /** Runs a native method off the core's thread and answers with its value, or each value of its stream. */
  private fun native(message: Outgoing) {
    val id = message.id
    val provider = providers[message.name]
    if (provider == null) {
      Log.e(tag, "the app hasn't provided the native interface ${message.name}")
      if (id != 0) refuse(id, "invalid", "The app hasn't provided ${message.name}; pass an implementation when it makes the core")
      return
    }
    val asked = generation
    fun reply(ok: Boolean, value: String, more: Boolean = false) {
      if (id != 0 && generation == asked) answer(id, ok, value, more)
    }
    val job = scope.launch(start = CoroutineStart.LAZY) {
      try {
        when (val result = provider(message.method ?: "", NativeArguments.parse(message.args ?: "[]"))) {
          is NativeResult.Value -> reply(true, result.json)
          NativeResult.None -> reply(true, "null")
          is NativeResult.Stream -> {
            result.values.collect { reply(true, it, more = true) }
            reply(true, "")
          }
        }
      } catch (_: CancellationException) {
        reply(true, "")
      } catch (error: CoreError) {
        if (id != 0 && generation == asked) refuse(id, error.code, error.message)
      } catch (error: Exception) {
        Log.e(tag, "${message.name}.${message.method} failed", error)
        if (id != 0 && generation == asked) refuse(id, "error", error.toString())
      } finally {
        nativeJobs.remove(id)
      }
    }
    if (id != 0) nativeJobs[id] = job
    job.start()
  }

  /** Tells the core when the app goes to the background and comes back, and when the network goes and comes back. Kept values are saved on the way out, as the app may not come back. */
  private fun watchSystem() {
    ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
      override fun onStart(owner: LifecycleOwner) = tell(active = true)

      override fun onStop(owner: LifecycleOwner) {
        keeper.flush()
        tell(active = false)
      }
    })
    val connectivity = handlers.context.getSystemService(ConnectivityManager::class.java) ?: return
    val networks = ConcurrentHashMap.newKeySet<Network>()
    connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        networks.add(network)
        tell(online = true)
      }

      override fun onLost(network: Network) {
        networks.remove(network)
        if (networks.isEmpty()) tell(online = false)
      }
    })
  }

  private fun tell(active: Boolean? = null, online: Boolean? = null) = synchronized(gate) {
    if (active != null) this.active = active
    if (online != null) this.online = online
    post(wire.encodeToString(SystemMessage.serializer(), SystemMessage(-1, active, online)))
  }

  /** Debug builds: answers `tscore state` and `tscore call --android` on an abstract socket, which only `adb forward` and the app itself may reach. */
  private fun serveControl(dev: Dev) {
    val server = try {
      LocalServerSocket("tscore-$name")
    } catch (error: IOException) {
      Log.i(tag, "tscore state is off: ${error.message}")
      return
    }
    Thread({
      while (true) {
        val socket = server.accept()
        scope.launch(Dispatchers.IO) { socket.use { answerControl(it, dev) } }
      }
    }, "$name control").apply { isDaemon = true }.start()
  }

  private suspend fun answerControl(socket: LocalSocket, dev: Dev) {
    if (socket.peerCredentials.uid !in setOf(Process.myUid(), SHELL_UID, ROOT_UID)) return
    val line = socket.inputStream.bufferedReader().readLine() ?: return
    val reply = try {
      val request = wire.decodeFromString(ControlRequest.serializer(), line)
      when {
        request.info == true -> ControlReply(true, wire.encodeToString(AppInfo.serializer(), AppInfo(handlers.context.packageName, dev.api)))
        request.reload != null -> ControlReply(true, reload(request.reload))
        else -> ControlReply(true, call(request.call ?: "", request.args ?: "[]", request.model ?: 0))
      }
    } catch (error: CoreError) {
      ControlReply(false, code = error.code, message = error.message)
    } catch (_: Exception) {
      ControlReply(false, code = "invalid", message = "send one JSON line, like {\"call\":\"tscore.state\"}")
    }
    socket.outputStream.write("${wire.encodeToString(ControlReply.serializer(), reply)}\n".encodeToByteArray())
  }

  /**
   * Debug builds: loads a core `tscore dev` wrote into the app's files as tscore/reload/<file>, whose loader binds
   * ReloadedCore to it.
   */
  private fun reload(file: String): String {
    val library = File(handlers.context.filesDir, "tscore/reload/${File(file).name}")
    // Android loads code only from files nobody can write to.
    library.setReadOnly()
    try {
      System.load(library.path)
    } catch (error: UnsatisfiedLinkError) {
      throw CoreError("invalid", "the reloaded core couldn't load: ${error.message}")
    }
    suspendCore()
    resumeCore(ReloadedCore)
    Log.i(tag, "reloaded the core")
    return "null"
  }

  /** Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core. */
  @Synchronized
  private fun suspendCore() {
    generation++
    stopping.countDown()
    inbox.putFirst(Inbound.Stop)
    thread?.join()
    thread = null
    val had = synchronized(gate) {
      inbox.removeIf { it !is Inbound.ToCore || !it.kept }
      val waiting = inbox.mapNotNull { (it as Inbound.ToCore).call }.toSet()
      calls.keys.filter { it !in waiting }.mapNotNull { calls.remove(it) }
    }
    nativeJobs.values.forEach { it.cancel() }
    nativeJobs.clear()
    for (call in had) call.reply.completeExceptionally(CoreError("reload", "The core reloaded during this call"))
    io.stop()
  }

  /** Starts a core with what the last one had ahead of what's waiting: its state values, the device's news, the calls to make again and the open screen models. */
  @Synchronized
  private fun resumeCore(next: CoreLibrary) {
    library = next
    standIn = false
    synchronized(gate) {
      io = IO(this, generation)
      val first = mutableListOf("""{"id":0,"restore":${wire.encodeToString(states.toMap())}}""")
      if (active != null || online != null) first += wire.encodeToString(SystemMessage.serializer(), SystemMessage(-1, active, online))
      for ((function, arguments) in replays) first += wire.encodeToString(CallMessage.serializer(), CallMessage(-1, function, null, arguments))
      for ((id, model) in opened.toSortedMap()) {
        first += wire.encodeToString(OpenMessage.serializer(), OpenMessage(-1, model.model, id, model.arguments))
        for ((input, value) in model.inputs) first += wire.encodeToString(InputMessage.serializer(), InputMessage(-1, input, id, value, 0))
      }
      // What was posted meanwhile for an open model is in there already.
      inbox.removeIf { it !is Inbound.ToCore || !it.kept }
      for (message in first.asReversed()) inbox.putFirst(Inbound.ToCore(message, turnBudgetMs))
    }
    startThread()
  }

  /** Debug builds: runs the core in `tscore dev` while it's running, and the compiled one when it isn't as the app starts. */
  private fun follow(dev: Dev) {
    val attach = { within: Int -> DevCore.attach(this, dev, within) }
    var core = attach(1000)
    if (core == null) startThread()
    while (true) {
      while (core == null) {
        Thread.sleep(500)
        core = attach(0)
      }
      suspendCore()
      resumeCore(core)
      val asked = generation
      core.read { lines -> synchronized(gate) { if (generation == asked) inbox.put(Inbound.FromCore(lines)) } }
      suspendCore()
      core = attach(0)
      if (core == null) Log.i(tag, "tscore dev stopped: waiting for it")
    }
  }

  /** Fails the calls waiting on a turn that has run past stuckAfterMs. */
  private fun failStuckCalls() {
    val started = turnStarted
    if (started == 0L || SystemClock.elapsedRealtime() - started < stuckAfterMs || calls.isEmpty()) return
    Log.e(tag, "a turn has run past $stuckAfterMs ms, so ${calls.size} waiting calls failed as timeout")
    for ((id, call) in calls) {
      if (calls.remove(id) != null) call.reply.completeExceptionally(CoreError("timeout", "${call.function} waited on a turn that ran past $stuckAfterMs ms"))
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

    /** The core's messages: read leniently, since each op uses only some fields. */
    private val wire = Json {
      ignoreUnknownKeys = true
      explicitNulls = false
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

@Serializable
private class ControlRequest(val call: String? = null, val args: String? = null, val model: Int? = null, val info: Boolean? = null, val reload: String? = null)

@Serializable
private class AppInfo(val packageName: String, val api: String)

/** The core tscore dev loaded last, bound to it by that library's loader. */
internal object ReloadedCore : CoreLibrary {
  external override fun start(): ByteArray

  external override fun receive(message: ByteArray): ByteArray
}

@Serializable
private class ControlReply(val ok: Boolean, val value: String? = null, val code: String? = null, val message: String? = null)

@Serializable
private class CallMessage(val id: Int, val call: String, val model: Int?, val args: String)

@Serializable
private class OpenMessage(val id: Int, val open: String, val model: Int, val args: String)

@Serializable
private class InputMessage(val id: Int, val input: String, val model: Int, val value: String, val seq: Int)

@Serializable
private class Swapped(val swapped: String, val threw: String?)

@Serializable
private class SystemMessage(val id: Int, val active: Boolean?, val online: Boolean?)

@Serializable
private class AnswerMessage(val id: Int, val ok: Boolean, val value: String, val more: Boolean?)

@Serializable
private class Refusal(val code: String, val message: String)

/** Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields. */
@Serializable
internal class Outgoing(
  val op: String,
  val id: Int = 0,
  val value: String? = null,
  val name: String? = null,
  val model: Int? = null,
  val echo: Int? = null,
  val args: String? = null,
  val error: Failure? = null,
  val ms: Double? = null,
  val target: Int? = null,
  val url: String? = null,
  val method: String? = null,
  val headers: List<List<String>>? = null,
  val body: String? = null,
  val protocols: List<String>? = null,
  val socket: Int? = null,
  val data: String? = null,
  val code: Int? = null,
  val reason: String? = null,
  val path: String? = null,
  val db: Int? = null,
  val sql: String? = null,
  val params: List<JsonElement>? = null,
  val level: String? = null,
  val message: String? = null,
  val replay: Boolean? = null,
  val classes: List<Swap.Copied>? = null,
  val reset: List<Int>? = null,
) {
  @Serializable
  class Failure(val name: String, val message: String, val code: String, val stack: String)
}
