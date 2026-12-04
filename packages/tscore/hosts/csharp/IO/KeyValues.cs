using System.Security.Cryptography;
using System.Text;

namespace TSCore;

internal sealed partial class IO
{
  /// <summary>Key-value files, one per key, on the core's thread.</summary>
  private void KeyValue(long id, Outgoing message)
  {
    var folder = Path.Combine(engine.Folder, "kv");
    var name = message.Name ?? "";
    var file = Path.Combine(folder, KeyFiles.Name(name));
    switch (message.Op)
    {
      case "kv.get":
        Answer(id, true, File.Exists(file) ? Json(KeyFiles.Value(File.ReadAllBytes(file), name)) : "null");
        break;
      case "kv.set":
        Files.WriteAtomically(file, KeyFiles.Content(name, message.Value ?? ""));
        Answer(id, true, "null");
        break;
      case "kv.keys":
        Answer(id, true, Json(Files.Names(folder).Select(entry => KeyFiles.Key(folder, entry)).OfType<string>().Order(StringComparer.Ordinal).ToArray()));
        break;
      default:
        if (File.Exists(file)) File.Delete(file);
        Answer(id, true, "null");
        break;
    }
  }
}

/// <summary>Every host's file names for names: k and the UTF-8 in hex, or h and its SHA-256 when that's long, with the name at the file's start.</summary>
internal static class KeyFiles
{
  public static string Name(string name)
  {
    var bytes = Encoding.UTF8.GetBytes(name);
    var spelled = $"k{Convert.ToHexStringLower(bytes)}";
    return spelled.Length <= 200 ? spelled : $"h{Convert.ToHexStringLower(SHA256.HashData(bytes))}";
  }

  public static byte[] Content(string name, string value)
  {
    var bytes = Encoding.UTF8.GetBytes(value);
    if (Name(name)[0] == 'k') return bytes;
    var named = Encoding.UTF8.GetBytes(name);
    return [.. Encoding.UTF8.GetBytes($"{named.Length}\n"), .. named, .. bytes];
  }

  public static string Value(byte[] content, string name) =>
    Encoding.UTF8.GetString(Name(name)[0] == 'k' ? content : content.AsSpan(Header(content)?.End ?? content.Length));

  /// <summary>The name a file holds, or null when it isn't one of these files.</summary>
  public static string? Key(string folder, string file)
  {
    if (file.StartsWith('k') && file.Length % 2 == 1 && file.Skip(1).All(char.IsAsciiHexDigitLower))
      return Encoding.UTF8.GetString(Convert.FromHexString(file.AsSpan(1)));
    if (!file.StartsWith('h') || file.Length != 65 || !file.Skip(1).All(char.IsAsciiHexDigitLower)) return null;
    try
    {
      var content = File.ReadAllBytes(Path.Combine(folder, file));
      return Header(content) is { } header ? Encoding.UTF8.GetString(content.AsSpan(header.Start, header.End - header.Start)) : null;
    }
    catch (IOException)
    {
      return null;
    }
  }

  /// <summary>Where an h file's name starts and ends.</summary>
  private static (int Start, int End)? Header(byte[] content)
  {
    var line = Array.IndexOf(content, (byte)'\n');
    if (line < 0 || !int.TryParse(content.AsSpan(0, line), out var length) || length < 0 || line + 1 + length > content.Length) return null;
    return (line + 1, line + 1 + length);
  }
}
