package app.foundation.tscore

import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import kotlinx.serialization.Serializable
import okhttp3.Call
import okhttp3.Callback
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

@Serializable
private class Fetched(val status: Int, val statusText: String, val url: String, val headers: List<List<String>>, val body: String)

internal fun IO.fetch(id: Int, message: Outgoing) {
  val verb = message.method ?: "GET"
  val body = message.body?.toRequestBody() ?: if (verb == "POST" || verb == "PUT" || verb == "PATCH") ByteArray(0).toRequestBody() else null
  val request = request(id, "net.fetch", message.url, message.headers) { method(verb, body) } ?: return
  engine.handlers.client.newCall(request).enqueue(object : Callback {
    override fun onFailure(call: Call, e: IOException) = refuse(id, failureCode(e), e.message ?: e.toString())

    override fun onResponse(call: Call, response: Response) {
      val text = try {
        response.use { it.body.string() }
      } catch (error: IOException) {
        return refuse(id, failureCode(error), error.message ?: error.toString())
      }
      val headers = response.headers.map { (name, value) -> listOf(name, value) }
      answer(id, true, Engine.json.encodeToString(Fetched.serializer(), Fetched(response.code, response.message, response.request.url.toString(), headers, text)))
    }
  })
}

private fun failureCode(error: Throwable) = when (error) {
  is UnknownHostException, is ConnectException, is NoRouteToHostException -> "offline"
  is InterruptedIOException -> "timeout"
  else -> "error"
}
