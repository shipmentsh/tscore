package sh.shipment.tscore

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.serialization.Serializable
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

internal fun IO.openSocket(id: Int, message: Outgoing) {
  val request = request(id, "net.websocket", message.url, message.headers) {
    message.protocols?.takeIf { it.isNotEmpty() }?.let { header("Sec-WebSocket-Protocol", it.joinToString(", ")) }
  } ?: return
  val socket = Socket(this, id)
  sockets[id] = socket
  socket.web = client.newWebSocket(request, socket)
}

/** One socket: its news goes to the core until it closes, which it tells the core once, whoever closed it. */
internal class Socket(private val io: IO, private val id: Int) : WebSocketListener() {
  private val ended = AtomicBoolean()
  lateinit var web: WebSocket

  @Serializable
  private class News(val type: String, val data: String? = null, val code: Int? = null, val reason: String? = null)

  fun close(code: Int, reason: String?) {
    runCatching { web.close(code, reason) }
    end(code, reason ?: "")
  }

  private fun news(news: News, more: Boolean = true) = io.answer(id, true, Engine.json.encodeToString(News.serializer(), news), more)

  private fun end(code: Int, reason: String) {
    if (!ended.compareAndSet(false, true)) return
    io.sockets.remove(id)
    if (code == 1006) news(News("error"))
    news(News("close", code = code, reason = reason), more = false)
  }

  override fun onOpen(webSocket: WebSocket, response: Response) = news(News("open"))

  override fun onMessage(webSocket: WebSocket, text: String) = news(News("message", data = text))

  override fun onMessage(webSocket: WebSocket, bytes: ByteString) = news(News("message", data = bytes.utf8()))

  override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
    // A close frame with no status arrives as 1005, which can't be sent back.
    webSocket.close(if (code == 1005) 1000 else code, null)
  }

  override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = end(code, reason)

  override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = end(1006, "")
}
