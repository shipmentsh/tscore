package sh.shipment.tscore

import android.os.Handler
import android.os.Looper
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.jsonArray

/** A screen the app beside this one opened or closed, in `tscore dev --both`: the app goes there too. */
class FollowedScreen(
  /** The screen model's name, as the core exports it. */
  val name: String,
  /** Its arguments, as a JSON array. */
  val arguments: String,
  /** Whether it opened. It closed when this is false. */
  val opened: Boolean,
) {
  /** One of its arguments, decoded, or null when there's no such argument or it doesn't decode. */
  fun <T> argument(index: Int, deserializer: DeserializationStrategy<T>): T? = runCatching {
    wire.decodeFromJsonElement(deserializer, wire.parseToJsonElement(arguments).jsonArray[index])
  }.getOrNull()
}

/** Calls the handler, on the main thread, with each screen the app beside this one opens or closes in `tscore dev --both`. */
fun Engine.followScreens(handler: (FollowedScreen) -> Unit) {
  follower = handler
}

private val main by lazy { Handler(Looper.getMainLooper()) }

internal fun Engine.followed(message: Outgoing) {
  val name = message.name ?: return
  val screen = FollowedScreen(name, message.args ?: "[]", message.value != "close")
  main.post { follower?.invoke(screen) }
}
