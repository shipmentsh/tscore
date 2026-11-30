using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace TSCore;

internal sealed record CallMessage(long Id, string Call, long? Model, string Args);

internal sealed record OpenMessage(long Id, string Open, long Model, string Args);

internal sealed record InputMessage(long Id, string Input, long Model, string Value, long Seq);

internal sealed record SystemMessage(long Id, bool? Active, bool? Online);

internal sealed record RestoreMessage(long Id, Dictionary<string, string> Restore);

internal sealed record AnswerMessage(long Id, bool Ok, string Value, bool? More);

internal sealed record Refusal(string Code, string Message);

internal sealed record Failure(string Name, string Message, string Code, string Stack);

/// <summary>Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.</summary>
internal sealed record Outgoing(
  string Op,
  long Id = 0,
  string? Value = null,
  string? Name = null,
  long? Model = null,
  long? Echo = null,
  string? Args = null,
  Failure? Error = null,
  double? Ms = null,
  long? Target = null,
  string? Url = null,
  string? Method = null,
  List<List<string>>? Headers = null,
  string? Body = null,
  List<string>? Protocols = null,
  long? Socket = null,
  string? Data = null,
  int? Code = null,
  string? Reason = null,
  string? Path = null,
  long? Db = null,
  string? Sql = null,
  List<JsonElement>? Params = null,
  string? Level = null,
  string? Message = null,
  bool? Replay = null);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(CallMessage))]
[JsonSerializable(typeof(OpenMessage))]
[JsonSerializable(typeof(InputMessage))]
[JsonSerializable(typeof(SystemMessage))]
[JsonSerializable(typeof(RestoreMessage))]
[JsonSerializable(typeof(AnswerMessage))]
[JsonSerializable(typeof(Attach))]
[JsonSerializable(typeof(Attached))]
[JsonSerializable(typeof(Refusal))]
[JsonSerializable(typeof(ControlRequest))]
[JsonSerializable(typeof(ControlReply))]
[JsonSerializable(typeof(Outgoing))]
[JsonSerializable(typeof(Fetched))]
[JsonSerializable(typeof(News))]
[JsonSerializable(typeof(RunResult))]
[JsonSerializable(typeof(JsonElement[]))]
[JsonSerializable(typeof(string))]
internal sealed partial class HostJson : JsonSerializerContext
{
  /// <summary>Escapes only what JSON needs, so quotes and non-ASCII text stay short: the core reads it, not a browser.</summary>
  public static HostJson Wire => field ??= new(new JsonSerializerOptions(Default.Options) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
}
