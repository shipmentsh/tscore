package app.foundation.tscore

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import kotlinx.serialization.Serializable

@Serializable
private class Swapped(val swapped: String, val threw: String?)

/** Debug builds: runs the core in `tscore dev` while it's running, and the compiled one when it isn't as the app starts. */
internal fun Engine.follow(dev: Engine.Dev) {
  val attach = { within: Int -> DevCore.attach(this, dev, within) }
  var core = attach(1000)
  if (core == null) startThread()
  while (true) {
    while (core == null) {
      Thread.sleep(500)
      core = attach(0)
    }
    suspendCore()
    resumeCore(core)
    val asked = generation
    core.read { lines -> synchronized(gate) { if (generation == asked) inbox.put(Inbound.FromCore(lines)) } }
    suspendCore()
    core = attach(0)
    if (core == null) Log.i(tag, "tscore dev stopped: waiting for it")
  }
}

/** Runs functions tscore dev has swapped, and tells it how that went. */
internal fun Engine.swap(message: Outgoing) {
  Handler(Looper.getMainLooper()).post {
    val failure = Swap.load(message.data ?: "", message.classes.orEmpty(), message.reset.orEmpty())
    var answered = false
    fun answer() {
      if (!answered) post(wire.encodeToString(Swapped(failure ?: "", Swap.thrown())))
      answered = true
    }
    // Once it's drawn, or soon when nothing is being drawn.
    Choreographer.getInstance().run { postFrameCallback { postFrameCallback { answer() } } }
    Handler(Looper.getMainLooper()).postDelayed(::answer, 500)
  }
}
