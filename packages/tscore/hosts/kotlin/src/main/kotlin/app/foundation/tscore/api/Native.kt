package app.foundation.tscore

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.decodeFromJsonElement

/** A native method's arguments, read in order as their types. */
class NativeArguments internal constructor(private val values: List<JsonElement>) {
  private var next = 0

  fun nextElement(): JsonElement = values.getOrElse(next++) { JsonNull }

  inline fun <reified T> next(): T = Engine.json.decodeFromJsonElement(nextElement())

  internal companion object {
    fun parse(json: String) = NativeArguments(Engine.json.parseToJsonElement(json) as? JsonArray ?: throw CoreError("invalid", "a native call's arguments aren't a list"))
  }
}

/** What a native method gives back: a value as JSON, nothing (a notice), or a flow of values as JSON. */
sealed interface NativeResult {
  class Value(val json: String) : NativeResult

  data object None : NativeResult

  class Stream(val values: Flow<String>) : NativeResult

  companion object {
    inline fun <reified T> encoding(values: Flow<T>): NativeResult = Stream(values.map { Engine.encode(it) })
  }
}

typealias NativeHandler = suspend (method: String, arguments: NativeArguments) -> NativeResult
