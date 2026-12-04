using System.Collections.Concurrent;

namespace TSCore;

internal sealed partial class IO
{
  private readonly ConcurrentDictionary<long, Timer> timers = new();

  private void StartTimer(long id, double ms)
  {
    // Started only once it's in the map, so even a 0 ms timer finds itself there.
    var timer = new Timer(_ => Fire(id));
    timers[id] = timer;
    timer.Change(TimeSpan.FromMilliseconds(double.IsNaN(ms) ? 0 : Math.Clamp(ms, 0, 4294967294)), Timeout.InfiniteTimeSpan);
  }

  private void Fire(long id)
  {
    if (!timers.TryRemove(id, out var timer)) return;
    timer.Dispose();
    Answer(id, true, "");
  }

  private void CancelTimer(long id)
  {
    if (timers.TryRemove(id, out var timer)) timer.Dispose();
  }
}
