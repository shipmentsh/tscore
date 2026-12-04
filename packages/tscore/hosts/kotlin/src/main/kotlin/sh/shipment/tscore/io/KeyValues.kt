package sh.shipment.tscore

import java.io.File

/** Key-value files, one per key. */
internal fun IO.keyValue(id: Int, message: Outgoing) {
  val name = message.name ?: ""
  val file = named("kv", name)
  try {
    when (message.op) {
      "kv.keys" -> answer(id, true, Engine.encode(keys(File(home, "kv"))))
      "kv.get" -> {
        val value = if (file.exists()) unstored(file.name, file.readBytes())?.second else null
        answer(id, true, if (value == null) "null" else Engine.encode(value.decodeToString()))
      }
      "kv.set" -> {
        file.writeAtomically(stored(name, (message.value ?: "").encodeToByteArray()))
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

/** The names the folder's files hold, sorted by UTF-16 code unit; other files, such as one still being written, are skipped. */
private fun keys(folder: File) =
  folder.listFiles().orEmpty().mapNotNull { unstored(it.name, if (it.name.startsWith("h")) it.readBytes() else null)?.first }.sorted()
