package app.foundation.tscore

import java.util.concurrent.TimeUnit

/** ms 0 is scheduler.yield(): its answer joins the back of the inbox at once. */
internal fun IO.startTimer(id: Int, ms: Double) {
  if (ms <= 0) return answer(id, true, "")
  synchronized(timers) {
    timers[id] = engine.timers.schedule({ if (synchronized(timers) { timers.remove(id) } != null) answer(id, true, "") }, (ms * 1000).toLong(), TimeUnit.MICROSECONDS)
  }
}
