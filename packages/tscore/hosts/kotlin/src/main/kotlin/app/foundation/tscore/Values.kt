package app.foundation.tscore

import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalForInheritanceCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.decodeFromJsonElement

/** An exported function or a model's action: call it like a function, and collect whether it's running and how its last call failed. */
abstract class CoreAction(private val engine: Engine, private val model: Int) {
  private val _pending = MutableStateFlow(false)
  private val _failure = MutableStateFlow<CoreError?>(null)
  private var running = 0
  val pending: StateFlow<Boolean> = _pending.asStateFlow()

  /** The last call's failure, cleared when a call succeeds. A call a newer one replaced isn't a failure. */
  val failure: StateFlow<CoreError?> = _failure.asStateFlow()

  protected suspend fun call(function: String, arguments: String): String {
    count(1)
    try {
      return engine.call(function, arguments, model).also { _failure.value = null }
    } catch (error: CoreError) {
      if (error.code != "cancelled") _failure.value = error
      throw error
    } finally {
      count(-1)
    }
  }

  private fun count(by: Int) = synchronized(this) {
    running += by
    _pending.value = running > 0
  }
}

/**
 * An input: a StateFlow the UI also sets. Setting it changes it at once and sends the change; the core's echo of it is
 * ignored, and a value the core sets itself replaces it only when every edit is acknowledged, so the cursor never jumps.
 */
@OptIn(ExperimentalForInheritanceCoroutinesApi::class)
class CoreInput<T> private constructor(
  private val flow: MutableStateFlow<T>,
  private val serializer: KSerializer<T>,
  private val send: (json: String) -> Int,
) : StateFlow<T> by flow {
  constructor(initial: T, serializer: KSerializer<T>, send: (json: String) -> Int) : this(MutableStateFlow(initial), serializer, send)

  private var sent = 0
  private var acknowledged = 0

  override var value: T
    get() = flow.value
    set(next) = synchronized(this) {
      flow.value = next
      sent = send(Engine.json.encodeToString(serializer, next))
    }

  /** A value the core sent, on its thread. */
  fun receive(json: String, echo: Int) = synchronized(this) {
    if (echo > 0) acknowledged = maxOf(acknowledged, echo)
    else if (acknowledged >= sent) flow.value = Engine.json.decodeFromString(serializer, json)
  }
}

/** A native method's arguments, read in order as their types. */
class NativeArguments internal constructor(private val values: List<JsonElement>) {
  private var next = 0

  fun nextElement(): JsonElement = values.getOrElse(next++) { JsonNull }

  inline fun <reified T> next(): T = Engine.json.decodeFromJsonElement(nextElement())

  internal companion object {
    fun parse(json: String) = NativeArguments(Engine.json.parseToJsonElement(json) as? JsonArray ?: throw CoreError("invalid", "a native call's arguments aren't a list"))
  }
}

/** What a native method gives back: a value as JSON, nothing (a notice), or a flow of values as JSON. */
sealed interface NativeResult {
  class Value(val json: String) : NativeResult

  data object None : NativeResult

  class Stream(val values: Flow<String>) : NativeResult

  companion object {
    inline fun <reified T> encoding(values: Flow<T>): NativeResult = Stream(values.map { Engine.encode(it) })
  }
}

typealias NativeHandler = suspend (method: String, arguments: NativeArguments) -> NativeResult

/** The values of states marked keep, as files, so the first screen can draw them before the core is ready. */
internal class Keeper(private val folder: File, private val names: Set<String>, private val scope: CoroutineScope) {
  /** The latest value of each name not written yet, so a burst of changes is one write, off the core's thread. */
  private val waiting = ConcurrentHashMap<String, String>()
  private val writer = Dispatchers.IO.limitedParallelism(1)

  /** What was kept when the app started, read before the core's first values replace it. */
  private val first = names.mapNotNull { name -> File(folder, name).takeIf { it.exists() }?.let { name to it.readText() } }.toMap()
  private val sizes = names.associateWithTo(HashMap()) { first[it]?.encodeToByteArray()?.size ?: 0 }

  fun read(name: String): String? = first[name]

  fun write(name: String, value: String) {
    if (name in names && waiting.put(name, value) == null) scope.launch(writer) { waiting.remove(name)?.let { save(name, it) } }
  }

  /** Saves what's waiting now, on the calling thread. */
  fun flush() {
    for (name in waiting.keys) waiting.remove(name)?.let { save(name, it) }
  }

  /** A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped. */
  @Synchronized
  private fun save(name: String, value: String) {
    val file = File(folder, name)
    val size = value.encodeToByteArray().size
    val fits = size <= PER_VALUE && sizes.entries.sumOf { if (it.key == name) 0 else it.value } + size <= PER_APP
    sizes[name] = if (fits) size else 0
    if (fits) file.writeAtomically(value) else file.delete()
  }

  private companion object {
    const val PER_VALUE = 256 * 1024
    const val PER_APP = 1024 * 1024
  }
}

/** Writes through a temporary file, so a crash leaves the old text or the new, never half of it. */
internal fun File.writeAtomically(text: String) {
  parentFile?.mkdirs()
  val next = File(parentFile, "$name.new")
  next.writeText(text)
  if (!next.renameTo(this)) throw IOException("couldn't replace $path")
}
