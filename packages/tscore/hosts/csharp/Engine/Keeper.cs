using System.Text;

namespace TSCore;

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
      if (fits) Files.WriteAtomically(file, value);
      else File.Delete(file);
      sizes[name] = fits ? size : 0;
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
    {
    }
  }
}
