package app.foundation.tscore

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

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
