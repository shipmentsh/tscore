package sh.shipment.tscore

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

/** The core's messages: read leniently, since each op uses only some fields. */
internal val wire = Json {
  ignoreUnknownKeys = true
  explicitNulls = false
}

@Serializable
internal class CallMessage(val id: Int, val call: String, val model: Int?, val args: String)

@Serializable
internal class OpenMessage(val id: Int, val open: String, val model: Int, val args: String)

@Serializable
internal class InputMessage(val id: Int, val input: String, val model: Int, val value: String, val seq: Int)

@Serializable
internal class SystemMessage(
  val id: Int,
  val active: Boolean? = null,
  val online: Boolean? = null,
  val platform: String? = null,
  val appVersion: String? = null,
  val locale: String? = null,
  val timeZone: String? = null,
)

@Serializable
internal class AnswerMessage(val id: Int, val ok: Boolean, val value: String, val more: Boolean?)

@Serializable
internal class Refusal(val code: String, val message: String)

/** Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields. */
@Serializable
internal class Outgoing(
  val op: String,
  val id: Int = 0,
  val value: String? = null,
  val name: String? = null,
  val model: Int? = null,
  val echo: Int? = null,
  val args: String? = null,
  val error: Failure? = null,
  val ms: Double? = null,
  val target: Int? = null,
  val url: String? = null,
  val method: String? = null,
  val headers: List<List<String>>? = null,
  val body: String? = null,
  val bytes: String? = null,
  val protocols: List<String>? = null,
  val socket: Int? = null,
  val data: String? = null,
  val code: Int? = null,
  val reason: String? = null,
  val path: String? = null,
  val db: Int? = null,
  val sql: String? = null,
  val params: List<JsonElement>? = null,
  val level: String? = null,
  val message: String? = null,
  val replay: Boolean? = null,
  val classes: List<Swap.Copied>? = null,
  val reset: List<Int>? = null,
  val hash: String? = null,
  val key: Jwk? = null,
  @SerialName("public") val other: Jwk? = null,
  val iv: String? = null,
  val additionalData: String? = null,
  val salt: String? = null,
  val signature: String? = null,
  val iterations: Int? = null,
  val length: Int? = null,
  val saltLength: Int? = null,
  val namedCurve: String? = null,
  val modulusLength: Int? = null,
  val publicExponent: String? = null,
) {
  @Serializable
  class Failure(val name: String, val message: String, val code: String, val stack: String)
}

/** A key as crypto.* requests carry it: a JWK's own members, in base64url. */
@Serializable
internal class Jwk(
  val kty: String? = null,
  val crv: String? = null,
  val k: String? = null,
  val x: String? = null,
  val y: String? = null,
  val d: String? = null,
  val n: String? = null,
  val e: String? = null,
  val p: String? = null,
  val q: String? = null,
  val dp: String? = null,
  val dq: String? = null,
  val qi: String? = null,
)
