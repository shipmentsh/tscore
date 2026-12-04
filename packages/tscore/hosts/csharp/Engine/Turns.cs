using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;

namespace TSCore;

public sealed partial class Engine
{
  private void StartThread()
  {
    var (core, mine) = (library, generation);
    thread = new Thread(() => Run(core, mine), 8 * 1024 * 1024) { Name = $"{Name} core", IsBackground = true };
    thread.Start();
  }

  private void Run(ICoreLibrary library, int mine)
  {
    HandleTurn(library.Start(), mine);
    if (standIn)
    {
      // It has nothing to run, so what's for the core waits here for tscore dev's.
      Log("info", "this build's core runs in tscore dev: waiting for it");
      lock (gate)
      {
        while (generation == mine) Monitor.Wait(gate);
      }
      return;
    }
    while (Next(mine) is { } item)
    {
      if (item is Inbound.FromCore(var lines))
      {
        foreach (var line in lines) Handle(Encoding.UTF8.GetBytes(line), mine);
        Deliver();
      }
      else Turn(library, (Inbound.ToCore)item, mine);
    }
  }

  /// <summary>Hands the core one message, and logs a turn that ran past its budget.</summary>
  private void Turn(ICoreLibrary library, Inbound.ToCore item, int mine)
  {
    var (message, budget, _, _) = item;
    var started = Stopwatch.GetTimestamp();
    Interlocked.Exchange(ref turnStarted, started);
    var sent = library.Receive(message);
    Interlocked.Exchange(ref turnStarted, 0);
    var took = Stopwatch.GetElapsedTime(started);
    if (took > budget) Log("warn", $"a turn took {took.TotalMilliseconds:0} ms, past its {budget.TotalMilliseconds:0} ms budget, handling {Encoding.UTF8.GetString(message.AsSpan(0, Math.Min(message.Length, 120)))}");
    HandleTurn(sent, mine);
  }

  /// <summary>Waits for what the core handles next, and gives nothing once another core takes its place.</summary>
  private Inbound? Next(int mine)
  {
    lock (gate)
    {
      while (inbox.Count == 0 && generation == mine) Monitor.Wait(gate);
      if (generation != mine) return null;
      var item = inbox.First!.Value;
      inbox.RemoveFirst();
      return item;
    }
  }

  /// <summary>Handles what the core sent during a turn: each message is a kind byte (0 sent, 1 panic), a 4-byte length and its bytes.</summary>
  private void HandleTurn(ReadOnlySpan<byte> sent, int mine)
  {
    while (sent.Length >= 5)
    {
      var length = BinaryPrimitives.ReadInt32BigEndian(sent[1..]);
      var bytes = sent.Slice(5, length);
      if (sent[0] == 1) Log("fault", Encoding.UTF8.GetString(bytes));
      else Handle(bytes, mine);
      sent = sent[(5 + length)..];
    }
    Deliver();
  }

  /// <summary>Fails the calls waiting on a turn that has run past StuckAfter.</summary>
  private void FailStuckCalls()
  {
    var started = Interlocked.Read(ref turnStarted);
    if (started == 0 || Stopwatch.GetElapsedTime(started) < StuckAfter || calls.IsEmpty) return;
    Log("error", $"a turn has run past {StuckAfter}, so {calls.Count} waiting calls failed as timeout");
    foreach (var (id, call) in calls)
    {
      if (calls.TryRemove(id, out _)) call.Reply.TrySetException(new CoreError("timeout", $"{call.Function} waited on a turn that ran past {StuckAfter}"));
    }
  }
}
