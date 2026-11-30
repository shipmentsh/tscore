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
