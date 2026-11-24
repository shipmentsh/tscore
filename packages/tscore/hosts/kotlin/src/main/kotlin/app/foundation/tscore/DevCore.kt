package app.foundation.tscore

import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Build
import android.util.Log
import java.io.BufferedReader
import java.io.IOException
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * A core running in tscore dev: a socket carrying JSON lines both ways, a blank line ending each of the core's turns. It
 * ends when tscore dev has another to take its place, or stops. tscore dev gives the device the socket with adb reverse.
 */
internal class DevCore private constructor(private val socket: LocalSocket, private val reader: BufferedReader) : CoreLibrary {
  override fun start() = ByteArray(0)

  override fun receive(message: ByteArray): ByteArray {
    try {
      socket.outputStream.write(message + NEWLINE)
    } catch (_: IOException) {
      // read ends too, and the next core is told again.
    }
    return ByteArray(0)
  }

  /** Gives each turn's lines until the core goes. */
  fun read(turn: (List<String>) -> Unit) {
    var lines = mutableListOf<String>()
    try {
      while (true) {
        val line = reader.readLine() ?: break
        if (line.isNotEmpty()) lines += line
        else {
          turn(lines)
          lines = mutableListOf()
        }
      }
    } catch (_: IOException) {
    }
    socket.close()
  }

  @Serializable
  private class Attach(val attach: App)

  @Serializable
  private class App(val id: String, val folder: String, val api: Map<String, String>, val platform: String, val device: String, val app: String)

  @Serializable
  private class Attached(val attached: Boolean = false, val refused: String? = null)

  companion object {
    private const val NEWLINE = '\n'.code.toByte()
    private val id = UUID.randomUUID().toString()
    private val wire = Json { ignoreUnknownKeys = true }
    @Volatile private var refusal: String? = null

    /** Connects, when tscore dev is running and takes this app. With `within` ms, only when its core is ready by then. */
    fun attach(engine: Engine, dev: Engine.Dev, within: Int): DevCore? {
      val socket = LocalSocket()
      try {
        socket.connect(LocalSocketAddress("tscore-dev-${engine.name}"))
        // Any app can take the name, so only adb's own socket will do.
        if (socket.peerCredentials.uid in setOf(Engine.SHELL_UID, Engine.ROOT_UID)) {
          val app = App(id, dev.folder, dev.parts, "android", Build.MODEL, engine.handlers.context.packageName)
          socket.outputStream.write((wire.encodeToString(Attach.serializer(), Attach(app)) + "\n").encodeToByteArray())
          socket.soTimeout = within
          val reader = socket.inputStream.bufferedReader()
          val answer = reader.readLine()?.let { wire.decodeFromString(Attached.serializer(), it) }
          socket.soTimeout = 0
          if (answer?.attached == true) return DevCore(socket, reader)
          if (answer?.refused != null && answer.refused != refusal) Log.e(engine.tag, "tscore dev: ${answer.refused}")
          refusal = answer?.refused
        }
      } catch (_: IOException) {
      } catch (_: IllegalArgumentException) {
      }
      socket.close()
      return null
    }
  }
}
