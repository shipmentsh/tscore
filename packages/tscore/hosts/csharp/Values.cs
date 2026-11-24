using System.ComponentModel;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace TSCore;

/// <summary>Whether an action is running and how its last call failed. Pending and Failure raise PropertyChanged, for x:Bind.</summary>
public sealed class ActionStatus : INotifyPropertyChanged
{
  private int running;

  public event PropertyChangedEventHandler? PropertyChanged;

  public bool Pending => Volatile.Read(ref running) > 0;

  /// <summary>The last call's failure, cleared when a call succeeds. A call a newer one replaced isn't a failure.</summary>
  public CoreError? Failure { get; private set; }

  public async Task<T> Track<T>(Func<Task<T>> call)
  {
    if (Interlocked.Increment(ref running) == 1) Changed(nameof(Pending));
    try
    {
      var value = await call();
      Fail(null);
      return value;
    }
    catch (CoreError error) when (error.Code != "cancelled")
    {
      Fail(error);
      throw;
    }
    finally
    {
      if (Interlocked.Decrement(ref running) == 0) Changed(nameof(Pending));
    }
  }

  public Task Track(Func<Task> call) => Track(async () =>
  {
    await call();
    return true;
  });

  private void Fail(CoreError? error)
  {
    if (Failure == error) return;
    Failure = error;
    Changed(nameof(Failure));
  }

  private void Changed(string property) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(property));
}

/// <summary>An input's place in the echo rule: the core's echoes are already on screen, and its own changes wait until every edit is acknowledged.</summary>
public sealed class InputSync
{
  private long sent, acknowledged;

  public void Send(long seq) => sent = seq;

  /// <summary>Whether a value from the core should replace the local one.</summary>
  public bool Accepts(long echo)
  {
    if (echo > 0)
    {
      acknowledged = Math.Max(acknowledged, echo);
      return false;
    }
    return acknowledged >= sent;
  }
}

/// <summary>A native method's arguments, read in order as their types.</summary>
public sealed class NativeArguments
{
  private readonly JsonElement[] values;
  private int next;

  private NativeArguments(JsonElement[] values) => this.values = values;

  internal static NativeArguments Parse(string json)
  {
    try
    {
      return new(JsonSerializer.Deserialize(json, HostJson.Wire.JsonElementArray) ?? throw new JsonException());
    }
    catch (JsonException)
    {
      throw new CoreError("invalid", "a native call's arguments aren't a list");
    }
  }

  public T Next<T>(JsonTypeInfo<T> type)
  {
    var value = next < values.Length ? values[next] : default;
    next++;
    try
    {
      return value.ValueKind == JsonValueKind.Undefined ? JsonSerializer.Deserialize("null", type)! : value.Deserialize(type)!;
    }
    catch (JsonException error)
    {
      throw new CoreError("invalid", $"a native call's argument couldn't be read: {error.Message}");
    }
  }
}

/// <summary>What a native method gives back: a value as JSON, nothing (a notice), or values as JSON.</summary>
public sealed class NativeResult
{
  public string? Json { get; private init; }
  public IAsyncEnumerable<string>? Values { get; private init; }

  public static NativeResult None { get; } = new();

  public static NativeResult Of<T>(T value, JsonTypeInfo<T> type) => new() { Json = JsonSerializer.Serialize(value, type) };

  public static NativeResult Stream<T>(IAsyncEnumerable<T> values, JsonTypeInfo<T> type) => new() { Values = Encoded(values, type) };

  private static async IAsyncEnumerable<string> Encoded<T>(IAsyncEnumerable<T> values, JsonTypeInfo<T> type)
  {
    await foreach (var value in values) yield return JsonSerializer.Serialize(value, type);
  }
}

/// <summary>The app's implementation of a native interface: one method by name, its arguments, and a token cancelled when the core stops it.</summary>
public delegate Task<NativeResult> NativeHandler(string method, NativeArguments arguments, CancellationToken cancellation);

/// <summary>The values of states marked keep, as files, so the first window can draw them before the core is ready. Written on the core's thread.</summary>
internal sealed class Keeper
{
  private const int PerValue = 256 * 1024;
  private const int PerApp = 1024 * 1024;

  private readonly string folder;
  private readonly HashSet<string> names;
  private readonly Dictionary<string, int> sizes = [];

  public Keeper(string folder, IEnumerable<string> names)
  {
    this.folder = folder;
    this.names = [.. names];
    foreach (var name in this.names)
    {
      try
      {
        var file = Path.Combine(folder, name);
        if (File.Exists(file)) Kept[name] = File.ReadAllText(file);
      }
      catch (Exception error) when (error is IOException or UnauthorizedAccessException)
      {
      }
      sizes[name] = Kept.TryGetValue(name, out var value) ? Encoding.UTF8.GetByteCount(value) : 0;
    }
  }

  /// <summary>What was kept on the last run, read when the app starts.</summary>
  public Dictionary<string, string> Kept { get; } = [];

  /// <summary>A value over 256 KB, or one that would take the app past 1 MB, isn't kept, and its last kept value is dropped.</summary>
  public void Write(string name, string value)
  {
    if (!names.Contains(name)) return;
    var file = Path.Combine(folder, name);
    var size = Encoding.UTF8.GetByteCount(value);
    var fits = size <= PerValue && sizes.Where(other => other.Key != name).Sum(other => other.Value) + size <= PerApp;
    try
    {
      if (fits)
      {
        Directory.CreateDirectory(folder);
        File.WriteAllText($"{file}.new", value);
        File.Move($"{file}.new", file, overwrite: true);
      }
      else File.Delete(file);
      sizes[name] = fits ? size : 0;
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
    {
    }
  }
}
