package app.foundation.tscore

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.URI
import java.net.URLEncoder
import java.net.UnknownHostException
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** What the app can hand the core's I/O, such as its own OkHttpClient for proxies, pinning or logging. */
class Handlers private constructor(
  val client: OkHttpClient,
  /** Where `app:/` paths and key-value files live. Defaults to the app's no-backup files, since secrets can't be restored on another device anyway. */
  val storage: File,
  private val appContext: Context?,
) {
  constructor(context: Context, client: OkHttpClient = sharedClient, storage: File = context.noBackupFilesDir) : this(client, storage, context.applicationContext)

  /** The application's context, for the network and lifecycle. */
  val context: Context get() = appContext ?: error("a preview has no context")

  internal companion object {
    val sharedClient by lazy { OkHttpClient() }
    val preview by lazy { Handlers(sharedClient, File("preview"), null) }
  }
}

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

/** The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox. */
internal class IO(private val engine: Engine, private val generation: Int) {
  private val grants get() = engine.grants
  private val timers = HashMap<Int, ScheduledFuture<*>>()
  private val sockets = ConcurrentHashMap<Int, Socket>()
  private val databases = HashMap<Int, SQLiteConnection>()
  private var lastDatabase = 0
  private val driver by lazy { BundledSQLiteDriver() }
  private val home get() = File(engine.handlers.storage, "tscore/${engine.name}")
  private val secretKey by lazy(::loadSecretKey)

  /** Answers only the core that asked: after a dev reload, the old core's I/O goes nowhere. */
  private fun answer(id: Int, ok: Boolean, value: String, more: Boolean = false) {
    if (engine.generation == generation) engine.answer(id, ok, value, more)
  }

  private fun refuse(id: Int, code: String, message: String) {
    if (engine.generation == generation) engine.refuse(id, code, message)
  }

  /** A dev reload: the old core's timers, sockets and databases end, on the core's thread while it's stopped. */
  fun stop() {
    synchronized(timers) {
      timers.values.forEach { it.cancel(false) }
      timers.clear()
    }
    sockets.values.forEach { runCatching { it.web.cancel() } }
    sockets.clear()
    databases.values.forEach { runCatching { it.close() } }
    databases.clear()
  }

  fun handle(message: Outgoing) {
    val id = message.id
    when (message.op) {
      "timer" -> startTimer(id, message.ms ?: 0.0)
      "cancel" -> synchronized(timers) { timers.remove(message.target) }?.cancel(false)
      "fetch" -> fetch(id, message)
      "websocket.open" -> openSocket(id, message)
      "websocket.send" -> sockets[message.socket]?.web?.send(message.data ?: "")
      "websocket.close" -> sockets[message.socket]?.close(message.code ?: 1000, message.reason)
      "sqlite.open", "sqlite.exec", "sqlite.run", "sqlite.all", "sqlite.close" -> sqlite(id, message)
      "secret.get", "secret.set", "secret.delete" -> secret(id, message)
      "kv.get", "kv.set", "kv.delete" -> keyValue(id, message)
      "log" -> log(message)
      else -> refuse(id, "invalid", "The host has no handler for ${message.op}")
    }
  }

  // Timers

  /** ms 0 is scheduler.yield(): its answer joins the back of the inbox at once. */
  private fun startTimer(id: Int, ms: Double) {
    if (ms <= 0) return answer(id, true, "")
    synchronized(timers) {
      timers[id] = engine.timers.schedule({ if (synchronized(timers) { timers.remove(id) } != null) answer(id, true, "") }, (ms * 1000).toLong(), TimeUnit.MICROSECONDS)
    }
  }

  // fetch

  @Serializable
  private class Fetched(val status: Int, val statusText: String, val url: String, val headers: List<List<String>>, val body: String)

  private fun fetch(id: Int, message: Outgoing) {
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

  /** The request for a URL the grants allow, checked as OkHttp will send it, or null after refusing it. */
  private fun request(id: Int, kind: String, address: String?, headers: List<List<String>>?, build: Request.Builder.() -> Unit): Request? {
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

  private fun failureCode(error: Throwable) = when (error) {
    is UnknownHostException, is ConnectException, is NoRouteToHostException -> "offline"
    is InterruptedIOException -> "timeout"
    else -> "error"
  }

  private fun origin(address: String) = runCatching {
    val uri = URI(address)
    if (uri.port == -1) "${uri.scheme}://${uri.host}" else "${uri.scheme}://${uri.host}:${uri.port}"
  }.getOrDefault(address)

  // WebSocket

  @Serializable
  private class News(val type: String, val data: String? = null, val code: Int? = null, val reason: String? = null)

  /** One socket: its news goes to the core until it closes, which it tells the core once, whoever closed it. */
  private inner class Socket(private val id: Int) : WebSocketListener() {
    private val ended = AtomicBoolean()
    lateinit var web: WebSocket

    fun close(code: Int, reason: String?) {
      runCatching { web.close(code, reason) }
      end(code, reason ?: "")
    }

    private fun news(news: News, more: Boolean = true) = answer(id, true, Engine.json.encodeToString(News.serializer(), news), more)

    private fun end(code: Int, reason: String) {
      if (!ended.compareAndSet(false, true)) return
      sockets.remove(id)
      if (code == 1006) news(News("error"))
      news(News("close", code = code, reason = reason), more = false)
    }

    override fun onOpen(webSocket: WebSocket, response: Response) = news(News("open"))

    override fun onMessage(webSocket: WebSocket, text: String) = news(News("message", data = text))

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) = news(News("message", data = bytes.utf8()))

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      webSocket.close(code, null)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = end(code, reason)

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = end(1006, "")
  }

  private fun openSocket(id: Int, message: Outgoing) {
    val request = request(id, "net.websocket", message.url, message.headers) {
      message.protocols?.takeIf { it.isNotEmpty() }?.let { header("Sec-WebSocket-Protocol", it.joinToString(", ")) }
    } ?: return
    val socket = Socket(id)
    sockets[id] = socket
    socket.web = engine.handlers.client.newWebSocket(request, socket)
  }

  // SQLite, on the core's thread, with the SQLite build the app bundles so every device runs the same version

  @Serializable
  private class RunResult(val changes: Long, val lastInsertRowid: Long)

  private fun sqlite(id: Int, message: Outgoing) {
    try {
      when (message.op) {
        "sqlite.open" -> {
          val path = message.path ?: ""
          if (!grants.allows("sqlite.open", path)) return refuse(id, "refused", grants.missing("sqlite.open", path))
          databases[++lastDatabase] = driver.open(appFile(path).path)
          answer(id, true, lastDatabase.toString())
        }
        "sqlite.exec" -> {
          val db = database(message)
          for (sql in statements(message.sql ?: "")) db.prepare(sql).use { it.step() }
          answer(id, true, "null")
        }
        "sqlite.run" -> {
          val db = database(message)
          db.prepare(message.sql ?: "").use { statement ->
            bindAll(statement, message)
            while (statement.step()) continue
          }
          val result = db.prepare("select changes(), last_insert_rowid()").use { it.step(); RunResult(it.getLong(0), it.getLong(1)) }
          answer(id, true, Engine.json.encodeToString(RunResult.serializer(), result))
        }
        "sqlite.all" -> answer(id, true, rows(database(message), message).toString())
        else -> {
          databases.remove(message.db)?.close()
          answer(id, true, "null")
        }
      }
    } catch (error: Exception) {
      refuse(id, "error", error.message ?: error.toString())
    }
  }

  private fun database(message: Outgoing) = databases[message.db] ?: throw IllegalStateException("The database is closed")

  private fun rows(db: SQLiteConnection, message: Outgoing) = db.prepare(message.sql ?: "").use { statement ->
    bindAll(statement, message)
    val names = statement.getColumnNames()
    buildJsonArray {
      while (statement.step()) {
        addJsonObject {
          for ((column, name) in names.withIndex()) {
            put(name, when (statement.getColumnType(column)) {
              SQLITE_DATA_INTEGER -> JsonPrimitive(statement.getLong(column))
              SQLITE_DATA_FLOAT -> JsonPrimitive(statement.getDouble(column))
              SQLITE_DATA_NULL -> JsonNull
              else -> JsonPrimitive(statement.getText(column))
            })
          }
        }
      }
    }
  }

  private fun bindAll(statement: SQLiteStatement, message: Outgoing) {
    message.params.orEmpty().forEachIndexed { index, value -> bind(statement, index + 1, value) }
  }

  private fun bind(statement: SQLiteStatement, at: Int, value: JsonElement) {
    val primitive = value as? JsonPrimitive
    if (primitive == null || primitive is JsonNull) return statement.bindNull(at)
    if (primitive.isString) return statement.bindText(at, primitive.content)
    primitive.longOrNull?.let { return statement.bindLong(at, it) }
    primitive.doubleOrNull?.let { return statement.bindDouble(at, it) }
    primitive.booleanOrNull?.let { return statement.bindLong(at, if (it) 1 else 0) }
    statement.bindText(at, primitive.content)
  }

  private fun appFile(path: String): File {
    require(path.startsWith("app:/")) { "$path must start with app:/" }
    val relative = path.removePrefix("app:/")
    require(".." !in relative.split("/")) { "$path can't leave the app's storage" }
    return File(home, relative).also { it.parentFile?.mkdirs() }
  }

  /** A file per name, URL-encoded with a leading dot escaped, so no name reaches another folder. */
  private fun named(folder: String, name: String) = File(home, "$folder/${URLEncoder.encode(name, "UTF-8").replace(Regex("^\\."), "%2E")}")

  // Secrets, encrypted with a key the Android Keystore holds

  private fun secret(id: Int, message: Outgoing) {
    val name = message.name ?: ""
    if (!grants.allows("secret.keep", name)) return refuse(id, "refused", grants.missing("secret.keep", name))
    val file = named("secrets", name)
    try {
      when (message.op) {
        "secret.get" -> {
          if (!file.exists()) return answer(id, true, "null")
          val sealed = Base64.decode(file.readText(), Base64.NO_WRAP)
          val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(128, sealed, 0, 12)) }
          answer(id, true, Engine.encode(cipher.doFinal(sealed, 12, sealed.size - 12).decodeToString()))
        }
        "secret.set" -> {
          val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, secretKey) }
          file.writeAtomically(Base64.encodeToString(cipher.iv + cipher.doFinal((message.value ?: "").encodeToByteArray()), Base64.NO_WRAP))
          answer(id, true, "null")
        }
        else -> {
          file.delete()
          answer(id, true, "null")
        }
      }
    } catch (error: Exception) {
      refuse(id, "error", error.message ?: error.toString())
    }
  }

  private fun loadSecretKey(): SecretKey {
    val alias = "tscore.${engine.name}"
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(alias, null) as SecretKey?)?.let { return it }
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
  }

  // Key-value files

  private fun keyValue(id: Int, message: Outgoing) {
    val file = named("kv", message.name ?: "")
    try {
      when (message.op) {
        "kv.get" -> answer(id, true, if (file.exists()) Engine.encode(file.readText()) else "null")
        "kv.set" -> {
          file.writeAtomically(message.value ?: "")
          answer(id, true, "null")
        }
        else -> {
          file.delete()
          answer(id, true, "null")
        }
      }
    } catch (error: Exception) {
      refuse(id, "error", error.message ?: error.toString())
    }
  }

  // console

  private fun log(message: Outgoing) {
    val text = message.message ?: ""
    when (message.level) {
      "debug" -> Log.d(engine.tag, text)
      "warn" -> Log.w(engine.tag, text)
      "error" -> Log.e(engine.tag, text)
      else -> Log.i(engine.tag, text)
    }
  }

  private companion object {
    const val CIPHER = "AES/GCM/NoPadding"
  }
}

/**
 * Splits SQL into statements the way SQLite's sqlite3_complete reads it: a semicolon ends one unless it's in a
 * string, a quoted name or a comment, or inside a trigger's BEGIN ... END.
 */
internal fun statements(sql: String): List<String> {
  val found = mutableListOf<String>()
  var start = 0
  var i = 0
  var words = mutableListOf<String>()
  fun inTrigger() = words.size >= 2 && words[0] == "CREATE" && (words[1] == "TRIGGER" || (words.getOrNull(2) == "TRIGGER" && words[1].startsWith("TEMP")))
  while (i < sql.length) {
    val c = sql[i]
    when {
      c == '\'' || c == '"' || c == '`' || c == '[' -> {
        val close = if (c == '[') ']' else c
        i = sql.indexOf(close, i + 1).let { if (it == -1) sql.length else it }
      }
      c == '-' && sql.startsWith("--", i) -> i = sql.indexOf('\n', i).let { if (it == -1) sql.length else it }
      c == '/' && sql.startsWith("/*", i) -> i = sql.indexOf("*/", i + 2).let { if (it == -1) sql.length else it + 1 }
      c.isLetter() || c == '_' -> {
        val end = (i until sql.length).firstOrNull { !sql[it].isLetterOrDigit() && sql[it] != '_' } ?: sql.length
        words += sql.substring(i, end).uppercase()
        i = end - 1
      }
      c == ';' && (!inTrigger() || words.lastOrNull() == "END") -> {
        sql.substring(start, i + 1).takeIf { it.isNotBlank() }?.let(found::add)
        start = i + 1
        words = mutableListOf()
      }
    }
    i++
  }
  sql.substring(start).takeIf { it.isNotBlank() }?.let(found::add)
  return found
}
