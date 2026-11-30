namespace TSCore;

public sealed partial class Engine
{
  /// <summary>Follows the values and events of the core (model 0) or of a screen model.</summary>
  public void Listen(long model, Listener listener) => listeners[model] = listener;

  /// <summary>Opens a screen model, follows its values and events, and gives its id.</summary>
  public long Open(string model, string arguments, Listener listener)
  {
    var id = Interlocked.Increment(ref lastModel);
    listeners[id] = listener;
    lock (gate)
    {
      opened[id] = new(model, arguments, []);
      Post(Bytes(new OpenMessage(-1, model, id, arguments)));
    }
    return id;
  }

  /// <summary>The screen closed: the core stops its model's values. Releasing again does nothing.</summary>
  public void Release(long model)
  {
    if (!listeners.TryRemove(model, out _)) return;
    lock (gate)
    {
      opened.Remove(model);
      Post($"{{\"id\":-1,\"release\":{model}}}");
    }
  }

  /// <summary>Sends an input's new value as JSON and gives the number its echo will carry.</summary>
  public long SetInput(string name, string value, long model = 0)
  {
    var seq = Interlocked.Increment(ref lastSeq);
    lock (gate)
    {
      if (opened.TryGetValue(model, out var screen)) screen.Inputs[name] = value;
      Post(Bytes(new InputMessage(-1, name, model, value, seq)), kept: model == 0);
    }
    return seq;
  }

  /// <summary>Logs a value the generated API couldn't decode; the last good value stays.</summary>
  public void Report(Exception error, string value) => Log("error", $"{value} couldn't be read: {error.Message}");

  private sealed record Opened(string Model, string Arguments, Dictionary<string, string> Inputs);
}
