package sh.shipment.tscore

import android.os.SystemClock
import android.util.Log
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal fun Engine.startThread() {
  val core = library
  val stop = CountDownLatch(1)
  stopping = stop
  thread = Thread(null, { run(core, stop) }, "$name core", 8L * 1024 * 1024).apply { start() }
}

/** The core's thread: hands the core what's in the inbox, in order, until it's told to stop. */
private fun Engine.run(core: CoreLibrary, stop: CountDownLatch) {
  handleTurn(core.start())
  if (standIn) {
    // It has nothing to run, so what's for the core waits here for tscore dev's.
    Log.i(tag, "this build's core runs in tscore dev: waiting for it")
    return stop.await()
  }
  while (true) {
    when (val item: Inbound = inbox.take()) {
      is Inbound.FromCore -> item.lines.forEach { handle(it) }
      is Inbound.ToCore -> turn(core, item.message, item.budget)
      Inbound.Stop -> return
    }
  }
}

private fun Engine.turn(core: CoreLibrary, message: String, budget: Long) {
  val started = SystemClock.elapsedRealtime()
  synchronized(watch) {
    turnStarted = started
    if (!watching) {
      watching = true
      timers.schedule({ checkStuck() }, stuckAfterMs, TimeUnit.MILLISECONDS)
    }
  }
  val sent = core.receive(message.encodeToByteArray())
  turnStarted = 0
  val took = SystemClock.elapsedRealtime() - started
  if (took > budget) Log.w(tag, "a turn took $took ms, past its $budget ms budget, handling ${message.take(120)}")
  handleTurn(sent)
}

/** Handles what the core sent during a turn: each message is a kind byte (0 sent, 1 panic), a 4-byte length and its bytes. */
private fun Engine.handleTurn(sent: ByteArray) {
  var at = 0
  while (at + 5 <= sent.size) {
    val length = (sent[at + 1].toInt() and 0xff shl 24) or (sent[at + 2].toInt() and 0xff shl 16) or (sent[at + 3].toInt() and 0xff shl 8) or (sent[at + 4].toInt() and 0xff)
    val text = sent.decodeToString(at + 5, at + 5 + length)
    if (sent[at].toInt() == 1) Log.wtf(tag, text) else handle(text)
    at += 5 + length
  }
}

/** Scheduled only while turns run: fails the calls waiting on a turn that has run past stuckAfterMs, then checks each second. */
private fun Engine.checkStuck() {
  val ran = synchronized(watch) {
    val started = turnStarted
    if (started == 0L) {
      watching = false
      return
    }
    val ran = SystemClock.elapsedRealtime() - started
    timers.schedule({ checkStuck() }, if (ran < stuckAfterMs) stuckAfterMs - ran else 1000, TimeUnit.MILLISECONDS)
    ran
  }
  if (ran < stuckAfterMs || calls.isEmpty()) return
  Log.e(tag, "a turn has run past $stuckAfterMs ms, so ${calls.size} waiting calls failed as timeout")
  for ((id, call) in calls) {
    if (calls.remove(id) != null) call.reply.completeExceptionally(CoreError("timeout", "${call.function} waited on a turn that ran past $stuckAfterMs ms"))
  }
}
