package sh.shipment.tscore

import android.util.Base64
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import kotlinx.serialization.Serializable
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

@Serializable
private class Fetched(val status: Int, val statusText: String, val url: String, val headers: List<List<String>>, val body: String?, val bytes: String?)

internal fun IO.fetch(id: Int, message: Outgoing) {
  val verb = message.method ?: "GET"
  val sent = message.bytes?.let { Base64.decode(it, Base64.DEFAULT) } ?: message.body?.encodeToByteArray()
  val body = sent?.toRequestBody() ?: if (verb == "POST" || verb == "PUT" || verb == "PATCH") ByteArray(0).toRequestBody() else null
  val request = request(id, "net.fetch", message.url, message.headers) { method(verb, body) } ?: return
  send(id, request, 0)
}

/** Sends a request and follows its redirects itself, so each hop is checked against the grants as the first was. */
private fun IO.send(id: Int, request: Request, hops: Int, previous: Call? = null) {
  val call = client.newCall(request)
  if (previous == null) fetches[id] = call else if (!fetches.replace(id, previous, call)) return
  call.enqueue(object : Callback {
    override fun onFailure(call: Call, e: IOException) {
      if (!fetches.remove(id, call) && call.isCanceled()) return
      refuse(id, failureCode(e), e.message ?: e.toString())
    }

    override fun onResponse(call: Call, response: Response) {
      val location = if (response.code in setOf(301, 302, 303, 307, 308)) response.header("Location")?.let(response.request.url::resolve) else null
      if (location != null) {
        response.close()
        if (hops < MAX_REDIRECTS && grants.allowsUrl("net.fetch", location.toString())) return send(id, followed(response.request, response.code, location), hops + 1, call)
        if (!fetches.remove(id, call)) return
        if (hops == MAX_REDIRECTS) return refuse(id, "error", "${request.url} redirected more than $MAX_REDIRECTS times")
        return refuse(id, "refused", grants.missing("net.fetch", origin(location.toString())))
      }
      val bytes = try {
        response.use { it.body.bytes() }
      } catch (error: IOException) {
        if (!fetches.remove(id, call) && call.isCanceled()) return
        return refuse(id, failureCode(error), error.message ?: error.toString())
      }
      if (!fetches.remove(id, call)) return
      val headers = response.headers.map { (name, value) -> listOf(name, value) }
      val text = utf8(bytes)
      val fetched = Fetched(response.code, response.message, response.request.url.toString(), headers, text, if (text == null) Base64.encodeToString(bytes, Base64.NO_WRAP) else null)
      answer(id, true, Engine.json.encodeToString(Fetched.serializer(), fetched))
    }
  })
}

private const val MAX_REDIRECTS = 20

/** The request a redirect asks for, as fetch makes it: 301 and 302 after a POST, and 303 after anything but GET or HEAD, become a GET without a body; credentials stay with their origin. */
private fun followed(request: Request, code: Int, location: HttpUrl): Request {
  val next = request.newBuilder().url(location)
  if ((code == 303 && request.method != "GET" && request.method != "HEAD") || (code <= 302 && request.method == "POST")) {
    next.method("GET", null)
    listOf("Content-Type", "Content-Length", "Content-Encoding", "Content-Language", "Content-Location").forEach(next::removeHeader)
  }
  val url = request.url
  if (location.scheme != url.scheme || location.host != url.host || location.port != url.port) listOf("Authorization", "Cookie", "Proxy-Authorization").forEach(next::removeHeader)
  return next.build()
}

/** The body as text when it's UTF-8, without a byte order mark, as the web's TextDecoder reads it. */
private fun utf8(bytes: ByteArray) = try {
  bytes.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF")
} catch (_: CharacterCodingException) {
  null
}

private fun failureCode(error: Throwable) = when (error) {
  is UnknownHostException, is ConnectException, is NoRouteToHostException -> "offline"
  is InterruptedIOException -> "timeout"
  else -> "error"
}
