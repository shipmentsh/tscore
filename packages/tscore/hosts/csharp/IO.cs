using System.Buffers;
using System.Collections.Concurrent;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using SQLitePCL;
#if WINDOWS
using Windows.Security.Credentials;
#endif

namespace TSCore;

/// <summary>What the app can hand the core's I/O, such as its own HttpClient for proxies, pinning or logging.</summary>
public sealed class Handlers
{
  // As fetch outside a browser: cookies are the core's to keep and send.
  private static readonly HttpClient SharedClient = new(new SocketsHttpHandler { UseCookies = false });

  public HttpClient Client { get; init; } = SharedClient;

  /// <summary>Where app:/ paths and key-value files live. Defaults to the user's local app data.</summary>
  public string Storage { get; init; } = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
}

/// <summary>The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.</summary>
internal sealed partial class Grants(IEnumerable<string> lines)
{
  private readonly HashSet<string> lines = [.. lines];

  /// <summary>Whether a grant of this kind names the URL, a path under it, or it with a query. A path with a . or .. segment, even percent-encoded, is never allowed.</summary>
  public bool AllowsUrl(string kind, string url) => !DotSegment().IsMatch(url.AsSpan(0, url.IndexOfAny(['?', '#']) is var end and >= 0 ? end : url.Length)) && lines.Any(line =>
  {
    if (!line.StartsWith($"{kind} ", StringComparison.Ordinal)) return false;
    var prefix = line[(kind.Length + 1)..];
    return url == prefix || url.StartsWith(prefix.EndsWith('/') ? prefix : $"{prefix}/", StringComparison.Ordinal) || url.StartsWith($"{prefix}?", StringComparison.Ordinal);
  });

  public bool Allows(string kind, string value) => lines.Contains($"{kind} {value}");

  [GeneratedRegex(@"/(%2e|\.){1,2}(/|$)", RegexOptions.IgnoreCase)]
  private static partial Regex DotSegment();

  public static string Missing(string kind, string value) => $"The core needs the grant \"{kind} {value}\": add it to the grants its entry file exports";
}

/// <summary>The core's I/O. Requests arrive on the core's thread; answers go back through the engine's inbox.</summary>
internal sealed class IO(Engine engine, int generation)
{
  private readonly ConcurrentDictionary<long, Timer> timers = new();
  private readonly ConcurrentDictionary<long, Connection> sockets = new();
  private readonly Dictionary<long, SqliteConnection> databases = [];
  private long lastDatabase;

  private Grants Grants => engine.Grants;

  private void Answer(long id, bool ok, string value, bool more = false) => engine.Answer(generation, id, ok, value, more);

  private void Refuse(long id, string code, string message) => engine.Refuse(generation, id, code, message);

  /// <summary>A dev reload: the old core's timers, sockets and databases end, while its thread is stopped.</summary>
  public void Stop()
  {
    foreach (var timer in timers.Values) timer.Dispose();
    foreach (var connection in sockets.Values) connection.Socket.Abort();
    foreach (var database in databases.Values) database.Dispose();
    timers.Clear();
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
        case "websocket.open": _ = OpenSocket(id, message); break;
        case "websocket.send": SendOnSocket(message); break;
        case "websocket.close": CloseSocket(message); break;
        case "sqlite.open" or "sqlite.exec" or "sqlite.run" or "sqlite.all" or "sqlite.close": Sqlite(id, message); break;
        case "secret.get" or "secret.set" or "secret.delete": Secret(id, message); break;
        case "kv.get" or "kv.set" or "kv.delete": KeyValue(id, message); break;
        case "log": engine.Log(message.Level ?? "info", message.Message ?? ""); break;
        default: Refuse(id, "invalid", $"The host has no handler for {message.Op}"); break;
      }
    }
    catch (Exception error)
    {
      Refuse(id, "error", error.Message);
    }
  }

  private static string Json<T>(T value) => JsonSerializer.Serialize(value, (System.Text.Json.Serialization.Metadata.JsonTypeInfo<T>)HostJson.Wire.GetTypeInfo(typeof(T))!);

  /// <summary>The request's URL when it is one the grants allow, checked as it will be sent; otherwise the request is refused.</summary>
  private Uri? Allowed(long id, string kind, string? address)
  {
    if (!Uri.TryCreate(address, UriKind.Absolute, out var url)) Refuse(id, "invalid", $"{address} isn't a URL");
    else if (!Grants.AllowsUrl(kind, url.AbsoluteUri)) Refuse(id, "refused", Grants.Missing(kind, url.GetLeftPart(UriPartial.Authority)));
    else return url;
    return null;
  }

  // Timers

  private void StartTimer(long id, double ms)
  {
    // Started only once it's in the map, so even a 0 ms timer finds itself there.
    var timer = new Timer(_ => Fire(id));
    timers[id] = timer;
    timer.Change(TimeSpan.FromMilliseconds(Math.Clamp(ms, 0, 4294967294)), Timeout.InfiniteTimeSpan);
  }

  private void Fire(long id)
  {
    if (!timers.TryRemove(id, out var timer)) return;
    timer.Dispose();
    Answer(id, true, "");
  }

  private void CancelTimer(long id)
  {
    if (timers.TryRemove(id, out var timer)) timer.Dispose();
  }

  // fetch

  private async Task Fetch(long id, Outgoing message)
  {
    if (Allowed(id, "net.fetch", message.Url) is not { } url) return;
    try
    {
      using var request = new HttpRequestMessage(HttpMethod.Parse(message.Method ?? "GET"), url);
      if (message.Body is { } body) request.Content = new StringContent(body);
      foreach (var pair in message.Headers ?? [])
      {
        if (pair is not [var name, var value] || request.Headers.TryAddWithoutValidation(name, value) || request.Content is not { } content) continue;
        // Replaces StringContent's own text/plain.
        content.Headers.Remove(name);
        content.Headers.TryAddWithoutValidation(name, value);
      }
      using var response = await engine.Handlers.Client.SendAsync(request);
      var text = await response.Content.ReadAsStringAsync();
      var headers = response.Headers.Concat(response.Content.Headers).Select(header => new List<string> { header.Key, string.Join(", ", header.Value) }).ToList();
      Answer(id, true, Json(new Fetched((int)response.StatusCode, response.ReasonPhrase ?? "", response.RequestMessage?.RequestUri?.ToString() ?? url.ToString(), headers, text)));
    }
    catch (TaskCanceledException error)
    {
      Refuse(id, "timeout", error.Message);
    }
    catch (HttpRequestException error)
    {
      Refuse(id, error.InnerException is SocketException ? "offline" : "error", error.Message);
    }
    catch (Exception error)
    {
      Refuse(id, "error", error.Message);
    }
  }

  // WebSocket

  /// <summary>An open WebSocket and its last send: sends and the close go out one at a time, in order.</summary>
  private sealed class Connection(ClientWebSocket socket)
  {
    public ClientWebSocket Socket { get; } = socket;
    public Task Sending { get; set; } = Task.CompletedTask;
  }

  private async Task OpenSocket(long id, Outgoing message)
  {
    if (Allowed(id, "net.websocket", message.Url) is not { } url) return;
    var socket = new ClientWebSocket();
    sockets[id] = new Connection(socket);
    try
    {
      foreach (var protocol in message.Protocols ?? []) socket.Options.AddSubProtocol(protocol);
      foreach (var pair in message.Headers ?? []) if (pair is [var name, var value]) socket.Options.SetRequestHeader(name, value);
      await socket.ConnectAsync(url, engine.Handlers.Client, CancellationToken.None);
      News(id, new News("open"));
      await Listen(id, socket);
    }
    catch (Exception)
    {
      Closed(id, 1006, "");
    }
  }

  private async Task Listen(long id, ClientWebSocket socket)
  {
    var buffer = new byte[16 * 1024];
    var text = new MemoryStream();
    while (true)
    {
      var received = await socket.ReceiveAsync(buffer, CancellationToken.None);
      if (received.MessageType == WebSocketMessageType.Close)
      {
        Closed(id, (int?)socket.CloseStatus ?? 1005, socket.CloseStatusDescription ?? "");
        return;
      }
      text.Write(buffer, 0, received.Count);
      if (!received.EndOfMessage) continue;
      News(id, new News("message", Encoding.UTF8.GetString(text.GetBuffer(), 0, (int)text.Length)));
      text.SetLength(0);
    }
  }

  private void News(long id, News news) => Answer(id, true, Json(news), more: true);

  private void Closed(long id, int code, string reason)
  {
    if (!sockets.TryRemove(id, out var connection)) return;
    connection.Socket.Dispose();
    if (code == 1006) News(id, new News("error"));
    Answer(id, true, Json(new News("close", Code: code, Reason: reason)));
  }

  private void SendOnSocket(Outgoing message)
  {
    var id = message.Socket ?? 0;
    if (!sockets.TryGetValue(id, out var connection)) return;
    var data = new ArraySegment<byte>(Encoding.UTF8.GetBytes(message.Data ?? ""));
    connection.Sending = After(id, connection.Sending, () => connection.Socket.SendAsync(data, WebSocketMessageType.Text, true, CancellationToken.None));
  }

  private void CloseSocket(Outgoing message)
  {
    var id = message.Socket ?? 0;
    if (sockets.TryGetValue(id, out var connection)) connection.Sending = After(id, connection.Sending, () => Close(id, connection.Socket, message.Code ?? 1000, message.Reason ?? ""));
  }

  /// <summary>Runs a send or the close after the socket's earlier ones. A send that fails drops the connection.</summary>
  private async Task After(long id, Task before, Func<Task> next)
  {
    try
    {
      await before;
      await next();
    }
    catch (Exception)
    {
      Closed(id, 1006, "");
    }
  }

  /// <summary>Closes as the core asked, and tells it so even when the connection had already gone.</summary>
  private async Task Close(long id, ClientWebSocket socket, int code, string reason)
  {
    try
    {
      await socket.CloseOutputAsync((WebSocketCloseStatus)code, reason, CancellationToken.None);
    }
    catch (Exception)
    {
    }
    Closed(id, code, reason);
  }

  // SQLite, on the core's thread

  private void Sqlite(long id, Outgoing message)
  {
    switch (message.Op)
    {
      case "sqlite.open":
        var path = message.Path ?? "";
        if (!Grants.Allows("sqlite.open", path)) { Refuse(id, "refused", Grants.Missing("sqlite.open", path)); return; }
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = AppFile(path) }.ToString());
        connection.Open();
        databases[++lastDatabase] = connection;
        Answer(id, true, lastDatabase.ToString(System.Globalization.CultureInfo.InvariantCulture));
        break;
      case "sqlite.exec":
        using (var command = Command(message)) command.ExecuteNonQuery();
        Answer(id, true, "null");
        break;
      case "sqlite.run":
        using (var command = Command(message)) command.ExecuteNonQuery();
        var db = Database(message).Handle;
        Answer(id, true, Json(new RunResult(raw.sqlite3_changes(db), raw.sqlite3_last_insert_rowid(db))));
        break;
      case "sqlite.all":
        Answer(id, true, Rows(message));
        break;
      default:
        Database(message).Dispose();
        databases.Remove(message.Db ?? 0);
        Answer(id, true, "null");
        break;
    }
  }

  private SqliteConnection Database(Outgoing message) =>
    databases.TryGetValue(message.Db ?? 0, out var db) ? db : throw new InvalidOperationException("The database is closed");

  private SqliteCommand Command(Outgoing message)
  {
    var command = Database(message).CreateCommand();
    command.CommandText = Numbered(message.Sql ?? "");
    var index = 1;
    foreach (var value in message.Params ?? [])
    {
      object parameter = value.ValueKind switch
      {
        JsonValueKind.Number when value.TryGetInt64(out var whole) => whole,
        JsonValueKind.Number => value.GetDouble(),
        JsonValueKind.String => value.GetString()!,
        JsonValueKind.True => 1L,
        JsonValueKind.False => 0L,
        _ => DBNull.Value,
      };
      command.Parameters.AddWithValue($"?{index++}", parameter);
    }
    return command;
  }

  /// <summary>The SQL with each bare ? numbered, ?1 and on, since Microsoft.Data.Sqlite binds parameters by name.</summary>
  private static string Numbered(string sql)
  {
    var text = new StringBuilder(sql.Length + 8);
    var next = 1;
    for (var i = 0; i < sql.Length; i++)
    {
      var rest = sql.AsSpan(i + 1);
      var skip = sql[i] switch
      {
        '\'' => Through(rest, "'"),
        '"' => Through(rest, "\""),
        '`' => Through(rest, "`"),
        '[' => Through(rest, "]"),
        '-' when rest is ['-', ..] => Through(rest, "\n"),
        '/' when rest is ['*', ..] => 1 + Through(rest[1..], "*/"),
        _ => 0,
      };
      if (skip > 0)
      {
        text.Append(sql, i, skip + 1);
        i += skip;
      }
      else if (sql[i] == '?' && rest is not [>= '0' and <= '9', ..]) text.Append('?').Append(next++);
      else text.Append(sql[i]);
    }
    return text.ToString();
  }

  /// <summary>How much of the text a quote or comment runs through: up to its end, or all of it.</summary>
  private static int Through(ReadOnlySpan<char> text, string end) => text.IndexOf(end) is var at and >= 0 ? at + end.Length : text.Length;

  /// <summary>The query's rows as a JSON array of objects, blobs in base64.</summary>
  private string Rows(Outgoing message)
  {
    using var command = Command(message);
    using var reader = command.ExecuteReader();
    var buffer = new ArrayBufferWriter<byte>();
    using (var json = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
    {
      json.WriteStartArray();
      while (reader.Read())
      {
        json.WriteStartObject();
        for (var column = 0; column < reader.FieldCount; column++)
        {
          json.WritePropertyName(reader.GetName(column));
          switch (reader.GetValue(column))
          {
            case long whole: json.WriteNumberValue(whole); break;
            case double number: json.WriteNumberValue(number); break;
            case string value: json.WriteStringValue(value); break;
            case byte[] bytes: json.WriteBase64StringValue(bytes); break;
            default: json.WriteNullValue(); break;
          }
        }
        json.WriteEndObject();
      }
      json.WriteEndArray();
    }
    return Encoding.UTF8.GetString(buffer.WrittenSpan);
  }

  /// <summary>The file an app:/ path names, which has to be inside the core's folder.</summary>
  private string AppFile(string path)
  {
    if (!path.StartsWith("app:/", StringComparison.Ordinal)) throw new IOException($"{path} must start with app:/");
    var file = Path.GetFullPath(Path.Combine(engine.Folder, path[5..]));
    if (!file.StartsWith(engine.Folder + Path.DirectorySeparatorChar, StringComparison.Ordinal)) throw new IOException($"{path} can't leave the app's storage");
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    return file;
  }

#if WINDOWS
  // Secrets, in the Credential Locker

  private void Secret(long id, Outgoing message)
  {
    var name = message.Name ?? "";
    if (!Grants.Allows("secret.keep", name)) { Refuse(id, "refused", Grants.Missing("secret.keep", name)); return; }
    var vault = new PasswordVault();
    var resource = $"tscore.{engine.Name}";
    var found = Stored(vault, resource, name);
    if (message.Op == "secret.get")
    {
      Answer(id, true, found is null ? "null" : Json(found.Password));
      return;
    }
    if (found is not null) vault.Remove(found);
    if (message.Op == "secret.set") vault.Add(new PasswordCredential(resource, name, message.Value ?? ""));
    Answer(id, true, "null");
  }

  /// <summary>The stored credential with its password, or null when there's none.</summary>
  private static PasswordCredential? Stored(PasswordVault vault, string resource, string name)
  {
    try
    {
      return vault.Retrieve(resource, name);
    }
    catch (Exception error) when (error.HResult == unchecked((int)0x80070490))
    {
      return null;
    }
  }
#else
  private void Secret(long id, Outgoing message) => Refuse(id, "refused", "This host keeps secrets only on Windows");
#endif

  // Key-value files

  private void KeyValue(long id, Outgoing message)
  {
    var file = Path.Combine(engine.Folder, "kv", Uri.EscapeDataString(message.Name ?? ""));
    switch (message.Op)
    {
      case "kv.get":
        Answer(id, true, File.Exists(file) ? Json(File.ReadAllText(file)) : "null");
        break;
      case "kv.set":
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText($"{file}.new", message.Value ?? "");
        File.Move($"{file}.new", file, overwrite: true);
        Answer(id, true, "null");
        break;
      default:
        File.Delete(file);
        Answer(id, true, "null");
        break;
    }
  }
}
