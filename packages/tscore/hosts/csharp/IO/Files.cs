using System.Text;

namespace TSCore;

internal sealed partial class IO
{
  // Files can be large, so they run off the core's thread, one at a time in the order the cores asked, a reloaded one's too.
  private static readonly TaskFactory FileWork = new(new ConcurrentExclusiveSchedulerPair().ExclusiveScheduler);

  /// <summary>The core's files at app:/ paths, in folders a files.keep grant names, off the core's thread.</summary>
  private void AppFiles(long id, Outgoing message)
  {
    var path = message.Path ?? "";
    if (AppFile(id, path) is not { } file) return;
    var folder = path.LastIndexOf('/') is var end && end >= 0 ? (end == 4 ? "app:/" : path[..end]) : path;
    if (!Grants.AllowsFolder("files.keep", path)) { Refuse(id, "refused", Grants.Missing("files.keep", folder)); return; }
    FileWork.StartNew(() => RunAppFile(id, message, file));
  }

  private void RunAppFile(long id, Outgoing message, string file)
  {
    try
    {
      switch (message.Op)
      {
        case "file.read":
          Answer(id, true, File.Exists(file) ? Json(Convert.ToBase64String(File.ReadAllBytes(file))) : "null");
          break;
        case "file.write":
          Files.WriteAtomically(file, Convert.FromBase64String(message.Data ?? ""));
          Answer(id, true, "null");
          break;
        case "file.list":
          Answer(id, true, Json(Files.Names(file).Order(StringComparer.Ordinal).ToArray()));
          break;
        default:
          if (Directory.Exists(file)) Directory.Delete(file, recursive: true);
          else if (File.Exists(file)) File.Delete(file);
          Answer(id, true, "null");
          break;
      }
    }
    catch (FormatException)
    {
      Refuse(id, "invalid", "The file's data isn't base64");
    }
    catch (Exception error)
    {
      Refuse(id, "error", error.Message);
    }
  }

  /// <summary>The file an app:/ path names, in the core's files folder. A path with an empty, . or .. part after app:/, or one the platform would read as another path, is refused.</summary>
  private string? AppFile(long id, string path)
  {
    if (path.StartsWith("app:/", StringComparison.Ordinal) && !path[5..].Split('/').Any(part => part is "" or "." or ".." || part.Contains('\\') || part.Contains('\0') || part.Contains(':')))
    {
      var file = Path.Combine(engine.Folder, "files") + Path.DirectorySeparatorChar + path[5..].Replace('/', Path.DirectorySeparatorChar);
      if (Path.GetFullPath(file) == file) return file;
    }
    Refuse(id, "invalid", $"{path} must start with app:/ and have no empty, . or .. part, and no :, \\ or NUL");
    return null;
  }
}

internal static class Files
{
  /// <summary>What a file being written is called until it's whole. No percent-encoded name ends this way.</summary>
  private const string Writing = ".new#";

  public static void WriteAtomically(string file, string value) => WriteAtomically(file, Encoding.UTF8.GetBytes(value));

  /// <summary>Writes a file through one beside it, making its folder, so a reader never sees half of it.</summary>
  public static void WriteAtomically(string file, byte[] bytes)
  {
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    File.WriteAllBytes($"{file}{Writing}", bytes);
    File.Move($"{file}{Writing}", file, overwrite: true);
  }

  /// <summary>The names in a folder, without files still being written, or none when there's no folder.</summary>
  public static IEnumerable<string> Names(string folder) =>
    Directory.Exists(folder) ? Directory.EnumerateFileSystemEntries(folder).Select(entry => Path.GetFileName(entry)).Where(name => !name.EndsWith(Writing, StringComparison.Ordinal)) : [];
}
