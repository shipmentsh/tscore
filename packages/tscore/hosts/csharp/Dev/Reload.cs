namespace TSCore;

public sealed partial class Engine
{
  /// <summary>Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core.</summary>
  private void Suspend()
  {
    var ended = generation;
    lock (gate)
    {
      generation++;
      Monitor.PulseAll(gate);
    }
    thread?.Join();
    thread = null;
    List<Waiting> had = [];
    lock (gate)
    {
      KeepWaiting();
      var waiting = inbox.OfType<Inbound.ToCore>().Select(item => item.Call ?? 0).ToHashSet();
      foreach (var id in calls.Keys)
      {
        if (!waiting.Contains(id) && calls.TryRemove(id, out var call)) had.Add(call);
      }
    }
    OnUi(() =>
    {
      foreach (var (key, stop) in natives)
      {
        if (key.Generation == ended) stop.Cancel();
      }
    });
    foreach (var call in had) call.Reply.TrySetException(new CoreError("reload", "The core reloaded during this call"));
    io!.Stop();
  }

  /// <summary>Starts a core with what the last one had ahead of what's waiting: its state values, the device's news, the calls to make again and the open screen models.</summary>
  private void Resume(ICoreLibrary next)
  {
    library = next;
    standIn = false;
    lock (gate)
    {
      io = new IO(this, generation);
      List<byte[]> first = [Bytes(new RestoreMessage(0, states))];
      if (active is not null || online is not null) first.Add(Bytes(new SystemMessage(-1, active, online)));
      first.AddRange(replays.Select(call => Bytes(new CallMessage(-1, call.Function, null, call.Arguments))));
      foreach (var (id, screen) in opened)
      {
        first.Add(Bytes(new OpenMessage(-1, screen.Model, id, screen.Arguments)));
        first.AddRange(screen.Inputs.Select(input => Bytes(new InputMessage(-1, input.Key, id, input.Value, 0))));
      }
      // What was posted meanwhile for an open model is in there already.
      KeepWaiting();
      foreach (var message in Enumerable.Reverse(first)) inbox.AddFirst(new Inbound.ToCore(message, TurnBudget, null, false));
    }
    StartThread();
  }

  private void KeepWaiting()
  {
    foreach (var item in inbox.ToArray())
    {
      if (item is not Inbound.ToCore { Kept: true }) inbox.Remove(item);
    }
  }
}
