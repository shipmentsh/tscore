package sh.shipment.tscore

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

@Serializable
private class ControlRequest(val info: Boolean? = null, val reload: String? = null)

@Serializable
private class ControlReply(val ok: Boolean, val value: String? = null, val code: String? = null, val message: String? = null)

@Serializable
private class AppInfo(val packageName: String, val api: String)

/** Debug builds: answers `tscore state` and `tscore call --android` on an abstract socket, which only `adb forward` and the app itself may reach.
 * Other than the host's own info and reload, each line goes to the core as `tscore.control`, which checks its token. */
internal fun Engine.serveControl(dev: Engine.Dev) {
  val server = try {
    LocalServerSocket("tscore-$name")
  } catch (error: IOException) {
    Log.i(tag, "tscore state is off: ${error.message}")
    return
  }
  Thread({
    while (true) {
      val socket = server.accept()
      scope.launch(Dispatchers.IO) { socket.use { answerControl(it, dev) } }
    }
  }, "$name control").apply { isDaemon = true }.start()
}

private suspend fun Engine.answerControl(socket: LocalSocket, dev: Engine.Dev) {
  if (socket.peerCredentials.uid !in setOf(Process.myUid(), Engine.SHELL_UID, Engine.ROOT_UID)) return
  val line = socket.inputStream.bufferedReader().readLine() ?: return
  val reply = try {
    val request = wire.decodeFromString(ControlRequest.serializer(), line)
    when {
      request.info == true -> ControlReply(true, wire.encodeToString(AppInfo(handlers.context.packageName, dev.api)))
      request.reload != null -> ControlReply(true, reload(request.reload))
      else -> ControlReply(true, call("tscore.control", JsonArray(listOf(JsonPrimitive(line))).toString(), 0))
    }
  } catch (error: CoreError) {
    ControlReply(false, code = error.code, message = error.message)
  } catch (_: Exception) {
    ControlReply(false, code = "invalid", message = "send one JSON line, like {\"call\":\"tscore.state\"}")
  }
  socket.outputStream.write("${wire.encodeToString(reply)}\n".encodeToByteArray())
}
