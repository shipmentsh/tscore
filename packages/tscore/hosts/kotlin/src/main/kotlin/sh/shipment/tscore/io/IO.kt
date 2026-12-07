package sh.shipment.tscore

import android.util.Log
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import java.io.File
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledFuture
import okhttp3.Call
import okhttp3.Request

/** The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox. */
internal class IO(val engine: Engine, val generation: Int) {
  val grants get() = engine.grants
  val timers = HashMap<Int, ScheduledFuture<*>>()
  val fetches = ConcurrentHashMap<Int, Call>()
  val sockets = ConcurrentHashMap<Int, Socket>()
  val databases = HashMap<Int, SQLiteConnection>()
  var lastDatabase = 0
  val driver by lazy { BundledSQLiteDriver() }
  val home get() = File(engine.handlers.storage, "tscore/${engine.name}")
  val secretKey by lazy { loadSecretKey() }

  /** The app's client, following no redirects itself: fetch follows them, checking each against the grants. */
  val client by lazy { engine.handlers.client.newBuilder().followRedirects(false).followSslRedirects(false).build() }

  /** Answers only the core that asked: after a dev reload, the old core's I/O goes nowhere. */
  fun answer(id: Int, ok: Boolean, value: String, more: Boolean = false) = engine.answer(id, ok, value, more, generation)

  fun refuse(id: Int, code: String, message: String) = engine.refuse(id, code, message, generation)

  /** A dev reload: the old core's timers, fetches, sockets and databases end, on the core's thread while it's stopped. */
  fun stop() {
    synchronized(timers) {
      timers.values.forEach { it.cancel(false) }
      timers.clear()
    }
    fetches.values.forEach { quietly { it.cancel() } }
    fetches.clear()
    sockets.values.forEach { quietly { it.web.cancel() } }
    sockets.clear()
    databases.values.forEach { quietly { it.close() } }
    databases.clear()
  }

  fun handle(message: Outgoing) {
    val id = message.id
    when (message.op) {
      "timer" -> startTimer(id, message.ms ?: 0.0)
      "cancel" -> synchronized(timers) { timers.remove(message.target) }?.cancel(false)
      "fetch" -> fetch(id, message)
      "fetch.cancel" -> fetches.remove(message.target ?: 0)?.cancel()
      "websocket.open" -> openSocket(id, message)
      "websocket.send" -> sockets[message.socket]?.web?.send(message.data ?: "")
      "websocket.close" -> sockets[message.socket]?.close(message.code ?: 1000, message.reason)
      "sqlite.open", "sqlite.exec", "sqlite.run", "sqlite.get", "sqlite.all", "sqlite.close" -> sqlite(id, message)
      "secret.get", "secret.set", "secret.delete" -> secret(id, message)
      "kv.get", "kv.set", "kv.delete", "kv.keys" -> keyValue(id, message)
      "file.read", "file.write", "file.list", "file.delete" -> file(id, message)
      "crypto.digest", "crypto.hmac", "crypto.encrypt", "crypto.decrypt", "crypto.pbkdf2", "crypto.generate", "crypto.sign",
      "crypto.verify", "crypto.derive" -> crypto(id, message)
      "log" -> log(message)
      else -> refuse(id, "invalid", "The host has no handler for ${message.op}")
    }
  }

  /** The request for a URL the grants allow, checked as OkHttp will send it, or null after refusing it. */
  fun request(id: Int, kind: String, address: String?, headers: List<List<String>>?, build: Request.Builder.() -> Unit): Request? {
    val request = try {
      Request.Builder().url(address.orEmpty()).apply(build).apply {
        for (pair in headers.orEmpty()) if (pair.size == 2) addHeader(pair[0], pair[1])
      }.build()
    } catch (error: IllegalArgumentException) {
      refuse(id, "invalid", error.message ?: "$address isn't a URL")
      return null
    }
    // OkHttp sends ws: and wss: as http: and https:, so the grant is checked against the scheme the core asked for.
    val sent = request.url.toString().let { if (address.orEmpty().startsWith("ws", ignoreCase = true)) "ws${it.removePrefix("http")}" else it }
    if (grants.allowsUrl(kind, sent)) return request
    refuse(id, "refused", grants.missing(kind, origin(sent)))
    return null
  }

  fun origin(address: String) = runCatching {
    val uri = URI(address)
    if (uri.port == -1) "${uri.scheme}://${uri.host}" else "${uri.scheme}://${uri.host}:${uri.port}"
  }.getOrDefault(address)

  private fun log(message: Outgoing) {
    val text = message.message ?: ""
    when (message.level) {
      "debug" -> Log.d(engine.tag, text)
      "warn" -> Log.w(engine.tag, text)
      "error" -> Log.e(engine.tag, text)
      else -> Log.i(engine.tag, text)
    }
  }
}

/** Runs a step whose failure doesn't matter, such as closing what's already closed. */
internal inline fun quietly(step: () -> Unit) {
  try {
    step()
  } catch (ignored: Exception) {
  }
}
