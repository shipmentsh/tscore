namespace TSCore;

internal sealed partial class IO
{
  /// <summary>Key-value files, one per key, on the core's thread.</summary>
  private void KeyValue(long id, Outgoing message)
  {
    var file = Path.Combine(engine.Folder, "kv", Uri.EscapeDataString(message.Name ?? ""));
    switch (message.Op)
    {
      case "kv.get":
        Answer(id, true, File.Exists(file) ? Json(File.ReadAllText(file)) : "null");
        break;
      case "kv.set":
        Files.WriteAtomically(file, message.Value ?? "");
        Answer(id, true, "null");
        break;
      default:
        File.Delete(file);
        Answer(id, true, "null");
        break;
    }
  }
}
