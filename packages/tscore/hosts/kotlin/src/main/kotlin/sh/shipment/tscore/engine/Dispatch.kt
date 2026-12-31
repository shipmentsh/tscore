package sh.shipment.tscore

import android.util.Log
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** A message from the core, on its thread. */
internal fun Engine.handle(text: String) {
  val message = try {
    wire.decodeFromString(Outgoing.serializer(), text)
  } catch (error: Exception) {
    Log.wtf(tag, "unreadable message from the core", error)
    return refuseUnreadable(text, error)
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
      "follow" -> followed(message)
      else -> io.handle(message)
    }
  } catch (error: Exception) {
    Log.e(tag, "couldn't handle ${message.op}", error)
    if (message.id > 0 && message.op != "reply" && message.op != "fail") refuse(message.id, "error", error.toString())
  }
}

/** A request that didn't decode still gets an answer, so the core's promise doesn't wait forever. */
private fun Engine.refuseUnreadable(text: String, error: Exception) {
  val fields = runCatching { wire.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
  val id = fields["id"]?.jsonPrimitive?.intOrNull ?: return
  val op = fields["op"]?.jsonPrimitive?.content ?: return
  if (id > 0 && op !in setOf("reply", "fail", "state", "event")) refuse(id, "invalid", "The host couldn't read the core's $op request: $error", io.generation)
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
