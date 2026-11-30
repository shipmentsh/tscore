package app.foundation.tscore

import kotlinx.coroutines.ExperimentalForInheritanceCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.KSerializer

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
