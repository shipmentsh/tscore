using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace TSCore;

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
