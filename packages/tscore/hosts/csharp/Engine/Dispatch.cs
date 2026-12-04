using System.Text.Json;

namespace TSCore;

public sealed partial class Engine
{
  // On the core's thread, after a turn. mine is that thread's generation: a reload may have counted up already.
  private void Handle(ReadOnlySpan<byte> bytes, int mine)
  {
    Outgoing message;
    try
    {
      message = JsonSerializer.Deserialize(bytes, HostJson.Wire.Outgoing)!;
    }
    catch (JsonException error)
    {
      Log("fault", $"unreadable message from the core: {error.Message}");
      return;
    }
    switch (message.Op)
    {
      case "state" or "event":
        Queue(message);
        break;
      case "reply":
        Deliver();
        if (calls.TryRemove(message.Id, out var replied))
        {
          if (message.Replay == true) Remember(replied);
          replied.Reply.TrySetResult(message.Value ?? "null");
        }
        break;
      case "fail":
        Deliver();
        if (message.Id == -1) Log("error", $"a call made again after the reload failed: {message.Error?.Message}");
        if (calls.TryRemove(message.Id, out var failed)) failed.Reply.TrySetException(Failure(message.Error));
        break;
      case "native":
        Deliver();
        Native(message, mine);
        break;
      case "native.stop":
        StopNative(message.Target ?? 0, mine);
        break;
      case "standin":
        standIn = true;
        break;
      default:
        io!.Handle(message);
        break;
    }
  }

  private void Remember(Waiting call)
  {
    lock (gate)
    {
      replays.RemoveAll(made => made.Function == call.Function);
      replays.Add((call.Function, call.Arguments));
    }
  }

  private CoreError Failure(Failure? failure)
  {
    var error = failure is { } e ? new CoreError(e.Code, e.Name, e.Message, e.Stack) : new CoreError("error", "Error", "the core failed", "");
    if (error.CoreStack != "" && error.Code != "cancelled") Log("error", error.CoreStack);
    return error;
  }

  /// <summary>Holds a value or event until the turn ends, or until a reply or native call that should see it.</summary>
  private void Queue(Outgoing message)
  {
    if (message.Name is not { } name || message.Value is not { } value) return;
    var model = message.Model ?? 0;
    var kind = message.Op == "state" ? ValueKind.State : ValueKind.Event;
    if (kind == ValueKind.State && model == 0)
    {
      if (following) states[name] = value;
      keeper.Write(name, value);
    }
    delivering.Add(new(model, kind, name, value, message.Echo ?? 0));
  }

  /// <summary>Hands the queued values and events to their listeners in one post to the UI thread.</summary>
  private void Deliver()
  {
    if (delivering.Count == 0) return;
    var batch = delivering;
    delivering = [];
    OnUi(() => DeliverNow(batch));
  }

  private void DeliverNow(List<Delivery> batch)
  {
    foreach (var (model, kind, name, value, echo) in batch)
    {
      if (listeners.TryGetValue(model, out var listener)) listener(kind, name, value, echo);
    }
  }

  private readonly record struct Delivery(long Model, ValueKind Kind, string Name, string Value, long Echo);
}
