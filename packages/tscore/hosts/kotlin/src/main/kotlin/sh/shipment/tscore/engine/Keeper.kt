package sh.shipment.tscore

import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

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
    if (name in names && waiting.put(name, value) == null) scope.launch(writer) { saveWaiting(name) }
  }

  /** Saves what's waiting now, on the calling thread. */
  fun flush() {
    for (name in waiting.keys) saveWaiting(name)
  }

  /** Takes and saves a name's waiting value under one lock, so an older value is never written after a newer one. */
  @Synchronized
  private fun saveWaiting(name: String) {
    waiting.remove(name)?.let { save(name, it) }
  }

  /** A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped. */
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
