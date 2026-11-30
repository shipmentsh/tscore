namespace TSCore;

public sealed partial class Engine
{
  /// <summary>Registers the app's implementation of a native interface the core calls, by the id it passed to native().</summary>
  public void Provide(string native, NativeHandler handler) => providers[native] = handler;

  private void Native(Outgoing message)
  {
    var native = message.Name ?? "";
    if (!providers.TryGetValue(native, out var provider))
    {
      Log("error", $"the app hasn't provided the native interface {native}");
      if (message.Id != 0) Refuse(generation, message.Id, "invalid", $"The app hasn't provided {native}; pass an implementation when it makes the core");
      return;
    }
    var stop = new CancellationTokenSource();
    var asked = generation;
    if (message.Id != 0) natives[(asked, message.Id)] = stop;
    OnUi(() => _ = RunNative(message, provider, stop, asked));
  }

  /// <summary>Runs a native method on the UI thread and answers with its value, or each value of its stream. A notice (id 0) gets no answer.</summary>
  private async Task RunNative(Outgoing message, NativeHandler provider, CancellationTokenSource stop, int asked)
  {
    var id = message.Id;
    void Answer(bool ok, string value, bool more = false) => this.Answer(asked, id, ok, value, more);
    void Refuse(string code, string text) => this.Refuse(asked, id, code, text);
    try
    {
      var result = await provider(message.Method ?? "", NativeArguments.Parse(message.Args ?? "[]"), stop.Token);
      if (id == 0) return;
      if (result.Values is { } values)
      {
        await foreach (var value in values.WithCancellation(stop.Token)) Answer(true, value, more: true);
        Answer(true, "");
      }
      else Answer(true, result.Json ?? "null");
    }
    catch (OperationCanceledException)
    {
      if (id != 0) Answer(true, "");
    }
    catch (CoreError error)
    {
      if (id != 0) Refuse(error.Code, error.Message);
      else Log("error", $"{message.Name}.{message.Method} failed: {error.Message}");
    }
    catch (Exception error)
    {
      Log("error", $"{message.Name}.{message.Method} failed: {error}");
      if (id != 0) Refuse("error", error.Message);
    }
    finally
    {
      natives.TryRemove((asked, id), out _);
      stop.Dispose();
    }
  }

  /// <summary>The core stopped a native stream: its token is cancelled on the UI thread.</summary>
  private void StopNative(long target)
  {
    var asking = generation;
    OnUi(() => { if (natives.TryGetValue((asking, target), out var stop)) stop.Cancel(); });
  }
}
