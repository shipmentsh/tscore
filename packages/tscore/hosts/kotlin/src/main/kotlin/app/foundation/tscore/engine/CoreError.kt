package app.foundation.tscore

/** An error thrown in the core, or by a native implementation: its code, name, message and TypeScript stack. */
class CoreError(
  /** offline, timeout, refused, invalid, cancelled, error, or the app's own code. */
  val code: String,
  val name: String,
  override val message: String,
  val stack: String,
) : Exception(message) {
  constructor(code: String, message: String) : this(code, "CoreError", message, "")

  override fun toString() = "CoreError(code=$code, name=$name, message=$message, stack=$stack)"
}
