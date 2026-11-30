namespace TSCore;

internal static class Files
{
  /// <summary>Writes a file through a .new file beside it, making its folder, so a reader never sees half of it.</summary>
  public static void WriteAtomically(string file, string value)
  {
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    File.WriteAllText($"{file}.new", value);
    File.Move($"{file}.new", file, overwrite: true);
  }
}
