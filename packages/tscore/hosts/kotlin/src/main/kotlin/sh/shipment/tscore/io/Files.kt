package sh.shipment.tscore

import android.util.Base64
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** The file a kv or secret name is kept in, named as on every host: `k` and the name's UTF-8 in hex, or `h` and its SHA-256 when that's longer than 200. */
internal fun IO.named(folder: String, name: String) = File(home, "$folder/${fileName(name)}")

private fun fileName(name: String): String {
  val bytes = name.encodeToByteArray()
  val hex = "k${bytes.hex()}"
  return if (hex.length <= 200) hex else "h${MessageDigest.getInstance("SHA-256").digest(bytes).hex()}"
}

/** What a name's file holds: the value, after the name for an `h` file. */
internal fun stored(name: String, value: ByteArray): ByteArray {
  if (!fileName(name).startsWith("h")) return value
  val bytes = name.encodeToByteArray()
  return "${bytes.size}\n".encodeToByteArray() + bytes + value
}

/** A file's name and value, from its file name and bytes, or null for a file that isn't a name's. */
internal fun unstored(file: String, contents: ByteArray?): Pair<String, ByteArray?>? {
  if (file.startsWith("k")) return file.drop(1).unhex()?.utf8()?.let { Pair(it, contents) }
  if (!file.startsWith("h") || file.length != 65 || contents == null) return null
  val newline = contents.indexOf('\n'.code.toByte()).takeIf { it >= 0 } ?: return null
  val length = contents.copyOfRange(0, newline).decodeToString().toIntOrNull() ?: return null
  if (length < 0 || contents.size - newline - 1 < length) return null
  val name = contents.copyOfRange(newline + 1, newline + 1 + length).utf8() ?: return null
  return Pair(name, contents.copyOfRange(newline + 1 + length, contents.size))
}

private fun ByteArray.utf8() = runCatching { decodeToString(throwOnInvalidSequence = true) }.getOrNull()

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

private fun String.unhex(): ByteArray? {
  if (length % 2 != 0 || any { it !in '0'..'9' && it !in 'a'..'f' }) return null
  return ByteArray(length / 2) { substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

/** What a file being written is called until it's whole, as on every host. No name `named` encodes ends this way. */
internal const val WRITING = ".new#"

/** Writes through a temporary file, so a crash leaves the old bytes or the new, never half of them. */
internal fun File.writeAtomically(bytes: ByteArray) {
  parentFile?.mkdirs()
  val next = File(parentFile, "$name$WRITING")
  next.writeBytes(bytes)
  if (!next.renameTo(this)) throw IOException("couldn't replace $path")
}

internal fun File.writeAtomically(text: String) = writeAtomically(text.encodeToByteArray())

/** The file an app:/ path names, in the core's files folder, or null when a segment after app:/ is empty, . or .. */
internal fun IO.appFile(path: String): File? {
  if (!path.startsWith("app:/")) return null
  val relative = path.removePrefix("app:/")
  if (relative.split("/").any { it == "" || it == "." || it == ".." || '\\' in it || '\u0000' in it || ':' in it }) return null
  return File(home, "files/$relative")
}

internal fun IO.refuseInvalid(id: Int, path: String) = refuse(id, "invalid", "$path must start with app:/ and have no empty, . or .. segment, and no :, \\ or NUL")

/** One at a time and in order, off the core's thread, so a write never races another and a read sees what was written before it. */
private val fileWork = Dispatchers.IO.limitedParallelism(1)

/** The app's own files, under the folders `files.keep` grants. */
internal fun IO.file(id: Int, message: Outgoing) {
  val path = message.path ?: ""
  val file = appFile(path) ?: return refuseInvalid(id, path)
  val folder = path.substringBeforeLast('/').let { if (it == "app:") "app:/" else it }
  if (!grants.allowsFolder("files.keep", path)) return refuse(id, "refused", grants.missing("files.keep", folder))
  engine.scope.launch(fileWork) {
    try {
      answer(id, true, fileAnswer(file, message))
    } catch (error: CoreError) {
      refuse(id, error.code, error.message)
    } catch (error: Exception) {
      refuse(id, "error", error.message ?: error.toString())
    }
  }
}

private fun fileAnswer(file: File, message: Outgoing) = when (message.op) {
  "file.read" -> if (file.exists()) Engine.encode(Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)) else "null"
  "file.write" -> {
    val bytes = try {
      Base64.decode(message.data ?: "", Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      throw CoreError("invalid", "The file's data isn't base64")
    }
    file.writeAtomically(bytes)
    "null"
  }
  "file.list" -> Engine.encode(file.list()?.filterNot { it.endsWith(WRITING) }?.sorted().orEmpty())
  else -> {
    if (!file.deleteRecursively()) throw IOException("couldn't delete ${message.path}")
    "null"
  }
}
