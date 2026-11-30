package app.foundation.tscore.gradle

/** Whether a class is a file's top-level functions, or the composable lambdas Compose keeps apart from them. */
internal fun holdsFunctions(name: String): Boolean = simple(name).removePrefix(SINGLETONS).let { it.endsWith("Kt") && '$' !in it }

/** The class a file's functions are in, for it and for each class the compiler made for its lambdas. */
internal fun functionsOf(name: String): String? {
  val own = simple(name).removePrefix(SINGLETONS).substringBefore('$')
  return if (own.endsWith("Kt")) name.dropLast(simple(name).length) + own else null
}

private fun simple(name: String) = name.substringAfterLast('/')

internal const val SINGLETONS = "ComposableSingletons$"
internal const val SWAP_FIELD = "tscore\$swap"
internal const val SWAP = "app/foundation/tscore/Swap"
internal const val COMPOSER = "androidx/compose/runtime/Composer"
