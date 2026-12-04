namespace TSCore;

/// <summary>What the app can hand the core's I/O, such as its own HttpClient for proxies, pinning or logging.</summary>
public sealed class Handlers
{
  // As fetch outside a browser: cookies are the core's to keep and send. Redirects are the core's to follow, hop by hop
  // against its grants.
  private static readonly HttpClient SharedClient = new(new SocketsHttpHandler { UseCookies = false, AllowAutoRedirect = false });

  /// <summary>Give yours AllowAutoRedirect = false too: one that follows redirects itself is refused when it ends at a URL the grants don't name.</summary>
  public HttpClient Client { get; init; } = SharedClient;

  /// <summary>Where app:/ paths and key-value files live, in tscore\&lt;core&gt;. Defaults to a packaged app's LocalFolder, else the app's own folder in the user's local app data.</summary>
  public string Storage { get; init; } = App.Storage;
}

internal static class App
{
  /// <summary>The package family name when packaged, else the entry assembly's name, so apps whose cores share a name never share storage.</summary>
  public static string Id { get; } = Family() ?? System.Reflection.Assembly.GetEntryAssembly()?.GetName().Name ?? "app";

  public static string Storage => Folder() ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Id);

#if WINDOWS
  private static string? Family() => Packaged(() => Windows.ApplicationModel.Package.Current.Id.FamilyName);

  private static string? Folder() => Packaged(() => Windows.Storage.ApplicationData.Current.LocalFolder.Path);

  /// <summary>An unpackaged app has no package, and asking throws.</summary>
  private static string? Packaged(Func<string> read)
  {
    try
    {
      return read();
    }
    catch (Exception)
    {
      return null;
    }
  }
#else
  private static string? Family() => null;

  private static string? Folder() => null;
#endif
}
