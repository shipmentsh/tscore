package sh.shipment.tscore

import android.util.Log
import java.io.File

/** The core tscore dev loaded last, bound to it by that library's loader. */
internal object ReloadedCore : CoreLibrary {
  external override fun start(): ByteArray

  external override fun receive(message: ByteArray): ByteArray
}

/**
 * Debug builds: loads a core `tscore dev` wrote into the app's files as tscore-reload/<file>, whose loader binds
 * ReloadedCore to it.
 */
internal fun Engine.reload(file: String): String {
  val library = File(handlers.context.filesDir, "tscore-reload/${File(file).name}")
  // Android loads code only from files nobody can write to.
  library.setReadOnly()
  try {
    System.load(library.path)
  } catch (error: UnsatisfiedLinkError) {
    throw CoreError("invalid", "the reloaded core couldn't load: ${error.message}")
  }
  replaceCore(ReloadedCore)
  Log.i(tag, "reloaded the core")
  return "null"
}

/** Suspends the running core and, given one, starts the next, with no other reload in between. */
internal fun Engine.replaceCore(next: CoreLibrary?) = synchronized(this) {
  suspendCore()
  if (next != null) resumeCore(next)
}

/** Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core. */
internal fun Engine.suspendCore() = synchronized(this) {
  generation++
  stopping.countDown()
  inbox.putFirst(Inbound.Stop)
  thread?.join()
  thread = null
  val had = synchronized(gate) {
    keepWaiting()
    val waiting = inbox.mapNotNull { (it as Inbound.ToCore).call }.toSet()
    calls.keys.filter { it !in waiting }.mapNotNull { calls.remove(it) }
  }
  nativeJobs.values.forEach { it.cancel() }
  nativeJobs.clear()
  for (call in had) call.reply.completeExceptionally(CoreError("reload", "The core reloaded during this call"))
  io.stop()
}

/** Starts a core with what the last one had ahead of what's waiting: its state values, the device's news, the calls to make again and the open screen models. */
internal fun Engine.resumeCore(next: CoreLibrary) = synchronized(this) {
  library = next
  standIn = false
  synchronized(gate) {
    io = IO(this, generation)
    val first = mutableListOf("""{"id":0,"restore":${wire.encodeToString(states.toMap())}}""")
    first += wire.encodeToString(news())
    for ((function, arguments) in replays) first += wire.encodeToString(CallMessage(-1, function, null, arguments))
    for ((id, model) in opened.toSortedMap()) {
      first += wire.encodeToString(OpenMessage(-1, model.model, id, model.arguments))
      for ((input, value) in model.inputs) first += wire.encodeToString(InputMessage(-1, input, id, value, 0))
    }
    // What was posted meanwhile for an open model is in there already.
    keepWaiting()
    for (message in first.asReversed()) inbox.putFirst(Inbound.ToCore(message, turnBudgetMs))
  }
  startThread()
}

/** Drops what the next core is told again. */
private fun Engine.keepWaiting() {
  inbox.removeIf { it !is Inbound.ToCore || !it.kept }
}
