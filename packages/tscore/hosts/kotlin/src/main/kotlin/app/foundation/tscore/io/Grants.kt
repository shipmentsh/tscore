package app.foundation.tscore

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

  private val dotSegment = Regex("/(%2e|\\.){1,2}(/|$)", RegexOption.IGNORE_CASE)

  fun missing(kind: String, value: String) = "The core needs the grant \"$kind $value\": add it to the grants its entry file exports"
}
