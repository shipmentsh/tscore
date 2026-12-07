using System.Buffers;
using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using SQLitePCL;

namespace TSCore;

internal sealed partial class IO
{
  private readonly Dictionary<long, SqliteConnection> databases = [];
  // Prepared once per database and SQL, as Rust's prepare_cached does; cleared when it outgrows a usual app's queries.
  private readonly Dictionary<(long Db, string Sql), SqliteCommand> commands = [];
  private long lastDatabase;

  private void Sqlite(long id, Outgoing message)
  {
    switch (message.Op)
    {
      case "sqlite.open":
        var path = message.Path ?? "";
        if (AppFile(id, path) is not { } file) return;
        if (!Grants.Allows("sqlite.open", path)) { Refuse(id, "refused", Grants.Missing("sqlite.open", path)); return; }
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = file, Pooling = false }.ToString());
        connection.Open();
        databases[++lastDatabase] = connection;
        Answer(id, true, lastDatabase.ToString(CultureInfo.InvariantCulture));
        break;
      case "sqlite.exec":
        using (var command = Database(message).CreateCommand())
        {
          command.CommandText = message.Sql ?? "";
          command.ExecuteNonQuery();
        }
        Answer(id, true, "null");
        break;
      case "sqlite.run":
        Command(message).ExecuteNonQuery();
        var db = Database(message).Handle;
        Answer(id, true, Json(new RunResult(raw.sqlite3_changes(db), raw.sqlite3_last_insert_rowid(db))));
        break;
      case "sqlite.get":
        Answer(id, true, FirstRow(message));
        break;
      case "sqlite.all":
        Answer(id, true, Rows(message));
        break;
      default:
        if (databases.Remove(message.Db ?? 0, out var closing))
        {
          ForgetCommands(message.Db ?? 0);
          closing.Dispose();
        }
        Answer(id, true, "null");
        break;
    }
  }

  private SqliteConnection Database(Outgoing message) =>
    databases.TryGetValue(message.Db ?? 0, out var db) ? db : throw new InvalidOperationException("The database is closed");

  private SqliteCommand Command(Outgoing message)
  {
    var key = (message.Db ?? 0, message.Sql ?? "");
    if (!commands.TryGetValue(key, out var command))
    {
      if (commands.Count >= 256) ForgetCommands(null);
      command = Database(message).CreateCommand();
      command.CommandText = Numbered(key.Item2);
      commands[key] = command;
    }
    command.Parameters.Clear();
    var index = 1;
    foreach (var value in message.Params ?? [])
    {
      object parameter = value.ValueKind switch
      {
        JsonValueKind.Number when value.TryGetInt64(out var whole) => whole,
        JsonValueKind.Number => value.GetDouble(),
        JsonValueKind.String => value.GetString()!,
        JsonValueKind.Object when value.TryGetProperty("bytes", out var bytes) => bytes.GetBytesFromBase64(),
        JsonValueKind.True => 1L,
        JsonValueKind.False => 0L,
        _ => DBNull.Value,
      };
      command.Parameters.AddWithValue($"?{index++}", parameter);
    }
    return command;
  }

  /// <summary>Disposes the cached commands of one database, or of all of them.</summary>
  private void ForgetCommands(long? db)
  {
    foreach (var key in commands.Keys.Where(cached => db is null || cached.Db == db).ToList())
    {
      commands[key].Dispose();
      commands.Remove(key);
    }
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

  /// <summary>The query's first row as a JSON object, or "null" when there are none.</summary>
  private string FirstRow(Outgoing message)
  {
    using var reader = Command(message).ExecuteReader();
    if (!reader.Read()) return "null";
    var buffer = new ArrayBufferWriter<byte>();
    using (var json = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
      WriteRow(json, reader);
    return Encoding.UTF8.GetString(buffer.WrittenSpan);
  }

  /// <summary>The query's rows as a JSON array of objects, blobs as {"bytes": base64}.</summary>
  private string Rows(Outgoing message)
  {
    using var reader = Command(message).ExecuteReader();
    var buffer = new ArrayBufferWriter<byte>();
    using (var json = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
    {
      json.WriteStartArray();
      while (reader.Read()) WriteRow(json, reader);
      json.WriteEndArray();
    }
    return Encoding.UTF8.GetString(buffer.WrittenSpan);
  }

  private static void WriteRow(Utf8JsonWriter json, SqliteDataReader reader)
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
        case byte[] bytes:
          json.WriteStartObject();
          json.WriteBase64String("bytes", bytes);
          json.WriteEndObject();
          break;
        default: json.WriteNullValue(); break;
      }
    }
    json.WriteEndObject();
  }
}

internal sealed record RunResult(long Changes, long LastInsertRowid);
