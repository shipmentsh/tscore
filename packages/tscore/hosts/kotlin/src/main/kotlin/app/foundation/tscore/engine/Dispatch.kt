package app.foundation.tscore

import android.util.Log

/** A message from the core, on its thread. */
internal fun Engine.handle(text: String) {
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

private fun Engine.reply(message: Outgoing) {
  val call = calls.remove(message.id) ?: return
  if (message.replay == true) synchronized(gate) {
    replays.remove(call.function)
    replays[call.function] = call.arguments
  }
  call.reply.complete(message.value ?: "null")
}

private fun Engine.fail(message: Outgoing) {
  val error = message.error
  if (message.id == -1) Log.e(tag, "a call made again after the reload failed: ${error?.message}")
  val reply = calls.remove(message.id)?.reply ?: return
  val failure = if (error == null) CoreError("error", "Error", "the core failed", "")
    else CoreError(error.code, error.name, error.message, error.stack)
  if (failure.stack.isNotEmpty() && failure.code != "cancelled") Log.e(tag, failure.stack)
  reply.completeExceptionally(failure)
}

/** Hands a value or event to its listener. The core's own states are kept for a reload, and on disk when marked keep. */
private fun Engine.deliver(message: Outgoing) {
  val name = message.name ?: return
  val value = message.value ?: return
  val model = message.model ?: 0
  if (message.op == "state" && model == 0) {
    states[name] = value
    keeper.write(name, value)
  }
  listeners[model]?.receive(name, value, message.echo ?: 0)
}
