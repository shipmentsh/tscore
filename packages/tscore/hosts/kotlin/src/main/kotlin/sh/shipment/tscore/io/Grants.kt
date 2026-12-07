package sh.shipment.tscore

/** The capabilities the core's manifest names. A request for anything else is refused with the grant it needs. */
internal class Grants(lines: List<String>) {
  private val lines = lines.toSet()

  /** A URL grant covers that URL, the paths under it, and its query strings, never a path that climbs out with `..`. */
  fun allowsUrl(kind: String, url: String) = !dotSegment.containsMatchIn(url.substringBefore('?').substringBefore('#')) && lines.any { line ->
    if (!line.startsWith("$kind ")) return@any false
    val prefix = line.removePrefix("$kind ")
    url == prefix || url.startsWith(if (prefix.endsWith("/")) prefix else "$prefix/") || url.startsWith("$prefix?")
  }

  fun allows(kind: String, value: String) = "$kind $value" in lines

  /** A folder grant covers that folder and every path under it. */
  fun allowsFolder(kind: String, path: String) = lines.any { line ->
    line.startsWith("$kind ") && line.removePrefix("$kind ").removeSuffix("/").let { path == it || path.startsWith("$it/") }
  }

  private val dotSegment = Regex("(?:/|%2f|\\\\|%5c)(?:%2e|\\.){1,2}(?:[/\\\\;]|%2f|%5c|$)", RegexOption.IGNORE_CASE)

  fun missing(kind: String, value: String) = "The core needs the grant \"$kind $value\": add it to the grants its entry file exports"
}
