package app.foundation.tscore

import java.io.File
import java.io.IOException
import java.net.URLEncoder

/** A file per name, URL-encoded with a leading dot escaped, so no name reaches another folder. */
internal fun IO.named(folder: String, name: String) = File(home, "$folder/${URLEncoder.encode(name, "UTF-8").replace(Regex("^\\."), "%2E")}")

/** Writes through a temporary file, so a crash leaves the old text or the new, never half of it. */
internal fun File.writeAtomically(text: String) {
  parentFile?.mkdirs()
  val next = File(parentFile, "$name.new")
  next.writeText(text)
  if (!next.renameTo(this)) throw IOException("couldn't replace $path")
}
