using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace TSCore;

internal sealed record CallMessage(long Id, string Call, long? Model, string Args);

internal sealed record OpenMessage(long Id, string Open, long Model, string Args);

internal sealed record InputMessage(long Id, string Input, long Model, string Value, long Seq);

internal sealed record SystemMessage(long Id, bool? Active, bool? Online, string? Platform = null, string? AppVersion = null, string? Locale = null, string? TimeZone = null);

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
  string? Bytes = null,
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
  bool? Replay = null,
  string? Hash = null,
  Jwk? Key = null,
  Jwk? Public = null,
  string? Signature = null,
  string? Iv = null,
  string? AdditionalData = null,
  string? Salt = null,
  int? Iterations = null,
  int? Length = null,
  int? SaltLength = null,
  string? NamedCurve = null,
  int? ModulusLength = null,
  string? PublicExponent = null);

/// <summary>A key as crypto.* sends it: the JWK members, base64url.</summary>
internal sealed record Jwk(
  string? Kty = null,
  string? Crv = null,
  string? K = null,
  string? X = null,
  string? Y = null,
  string? D = null,
  string? N = null,
  string? E = null,
  string? P = null,
  string? Q = null,
  string? Dp = null,
  string? Dq = null,
  string? Qi = null);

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
[JsonSerializable(typeof(ControlReply))]
[JsonSerializable(typeof(Outgoing))]
[JsonSerializable(typeof(Jwk))]
[JsonSerializable(typeof(bool))]
[JsonSerializable(typeof(Fetched))]
[JsonSerializable(typeof(News))]
[JsonSerializable(typeof(RunResult))]
[JsonSerializable(typeof(JsonElement[]))]
[JsonSerializable(typeof(string[]))]
[JsonSerializable(typeof(string))]
internal sealed partial class HostJson : JsonSerializerContext
{
  /// <summary>Escapes only what JSON needs, so quotes and non-ASCII text stay short: the core reads it, not a browser.</summary>
  public static HostJson Wire => field ??= new(new JsonSerializerOptions(Default.Options) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
}
