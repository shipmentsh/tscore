using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace TSCore;

/// <summary>The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox.</summary>
internal sealed partial class IO(Engine engine, int generation)
{
  private readonly Engine engine = engine;
  private readonly int generation = generation;

  private Grants Grants => engine.Grants;

  private void Answer(long id, bool ok, string value, bool more = false) => engine.Answer(generation, id, ok, value, more);

  private void Refuse(long id, string code, string message) => engine.Refuse(generation, id, code, message);

  /// <summary>A dev reload: the old core's timers, fetches, sockets and databases end, while its thread is stopped.</summary>
  public void Stop()
  {
    foreach (var timer in timers.Values) timer.Dispose();
    foreach (var fetch in fetches.Values) fetch.Cancel();
    foreach (var connection in sockets.Values) connection.Socket.Abort();
    ForgetCommands(null);
    foreach (var database in databases.Values) database.Dispose();
    timers.Clear();
    fetches.Clear();
    sockets.Clear();
    databases.Clear();
  }

  /// <summary>Starts one request. One that fails is refused, so the core's thread keeps going.</summary>
  public void Handle(Outgoing message)
  {
    var id = message.Id;
    try
    {
      switch (message.Op)
      {
        case "timer": StartTimer(id, message.Ms ?? 0); break;
        case "cancel": CancelTimer(message.Target ?? 0); break;
        case "fetch": _ = Fetch(id, message); break;
        case "fetch.cancel": CancelFetch(message.Target ?? 0); break;
        case "websocket.open": _ = OpenSocket(id, message); break;
        case "websocket.send": SendOnSocket(message); break;
        case "websocket.close": CloseSocket(message); break;
        case "sqlite.open" or "sqlite.exec" or "sqlite.run" or "sqlite.get" or "sqlite.all" or "sqlite.close": Sqlite(id, message); break;
        case "secret.get" or "secret.set" or "secret.delete": Secret(id, message); break;
        case "kv.get" or "kv.set" or "kv.delete" or "kv.keys": KeyValue(id, message); break;
        case "file.read" or "file.write" or "file.list" or "file.delete": AppFiles(id, message); break;
        case "crypto.digest" or "crypto.hmac" or "crypto.encrypt" or "crypto.decrypt" or "crypto.pbkdf2" or "crypto.generate"
          or "crypto.sign" or "crypto.verify" or "crypto.derive": Crypto(id, message); break;
        case "log": engine.Log(message.Level ?? "info", message.Message ?? ""); break;
        default: Refuse(id, "invalid", $"The host has no handler for {message.Op}"); break;
      }
    }
    catch (Exception error)
    {
      Refuse(id, "error", error.Message);
    }
  }

  private static string Json<T>(T value) => JsonSerializer.Serialize(value, (JsonTypeInfo<T>)HostJson.Wire.GetTypeInfo(typeof(T))!);

  /// <summary>The request's URL when it is one the grants allow, checked as it will be sent; otherwise the request is refused.</summary>
  private Uri? Allowed(long id, string kind, string? address)
  {
    if (!Uri.TryCreate(address, UriKind.Absolute, out var url)) Refuse(id, "invalid", $"{address} isn't a URL");
    else if (!Grants.AllowsUrl(kind, url.AbsoluteUri)) Refuse(id, "refused", Grants.Missing(kind, url.GetLeftPart(UriPartial.Authority)));
    else return url;
    return null;
  }
}
