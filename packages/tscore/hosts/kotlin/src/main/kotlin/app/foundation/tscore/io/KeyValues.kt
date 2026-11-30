package app.foundation.tscore

/** Key-value files, one per key. */
internal fun IO.keyValue(id: Int, message: Outgoing) {
  val file = named("kv", message.name ?: "")
  try {
    when (message.op) {
      "kv.get" -> answer(id, true, if (file.exists()) Engine.encode(file.readText()) else "null")
      "kv.set" -> {
        file.writeAtomically(message.value ?: "")
        answer(id, true, "null")
      }
      else -> {
        file.delete()
        answer(id, true, "null")
      }
    }
  } catch (error: Exception) {
    refuse(id, "error", error.message ?: error.toString())
  }
}
