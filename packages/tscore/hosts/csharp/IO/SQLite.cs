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
  private long lastDatabase;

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
        Answer(id, true, lastDatabase.ToString(CultureInfo.InvariantCulture));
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
}

internal sealed record RunResult(long Changes, long LastInsertRowid);
