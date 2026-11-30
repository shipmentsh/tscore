using System.Text.Json;

namespace TSCore;

public sealed partial class Engine
{
  /// <summary>Calls an exported function, or a screen model's action, with its arguments as a JSON array, and returns its JSON result.</summary>
  public async Task<string> CallAsync(string function, string arguments, long model = 0)
  {
    var id = Interlocked.Increment(ref lastCall);
    var reply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
    try
    {
      lock (gate)
      {
        calls[id] = new(function, arguments, reply);
        Post(Bytes(new CallMessage(id, function, model == 0 ? null : model, arguments)), budgets.TryGetValue(function, out var ms) ? TimeSpan.FromMilliseconds(ms) : null, id, kept: true);
      }
      return await reply.Task.ConfigureAwait(false);
    }
    finally
    {
      calls.TryRemove(id, out _);
    }
  }

  /// <summary>Wakes the core for a background task the app scheduled, and fails as timeout if it isn't done in time.</summary>
  public async Task RunBackgroundAsync(string task, TimeSpan within)
  {
    try
    {
      await CallAsync("tscore.background", Arguments(JsonSerializer.Serialize(task, HostJson.Wire.String))).WaitAsync(within);
    }
    catch (TimeoutException)
    {
      throw new CoreError("timeout", $"{task} didn't finish within {within}");
    }
  }

  public static string Arguments(params ReadOnlySpan<string> values) => $"[{string.Join(",", values)}]";

  private sealed record Waiting(string Function, string Arguments, TaskCompletionSource<string> Reply);
}
