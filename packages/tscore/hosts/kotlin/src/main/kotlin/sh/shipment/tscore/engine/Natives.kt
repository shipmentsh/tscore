package sh.shipment.tscore

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** Runs a native method off the core's thread and answers with its value, or each value of its stream. */
internal fun Engine.native(message: Outgoing) {
  val id = message.id
  val provider = providers[message.name]
  if (provider == null) {
    Log.e(tag, "the app hasn't provided the native interface ${message.name}")
    if (id != 0) refuse(id, "invalid", "The app hasn't provided ${message.name}; pass an implementation when it makes the core")
    return
  }
  // This core's, not the engine's: a reload may have started while this turn runs.
  val asked = io.generation
  fun reply(ok: Boolean, value: String, more: Boolean = false) {
    if (id != 0) answer(id, ok, value, more, asked)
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
      if (id != 0) refuse(id, error.code, error.message, asked)
    } catch (error: Exception) {
      Log.e(tag, "${message.name}.${message.method} failed", error)
      if (id != 0) refuse(id, "error", error.toString(), asked)
    } finally {
      // A reloaded core reuses ids, so an older core's job leaves the new one's entry alone.
      nativeJobs.remove(id, coroutineContext.job)
    }
  }
  if (id != 0) nativeJobs[id] = job
  job.start()
}
