using System.Net.Sockets;
using System.Text;

namespace TSCore;

internal sealed partial class IO
{
  private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

  private async Task Fetch(long id, Outgoing message)
  {
    if (Allowed(id, "net.fetch", message.Url) is not { } url) return;
    try
    {
      var method = HttpMethod.Parse(message.Method ?? "GET");
      var first = url;
      // Redirects are followed here, not by HttpClient, so each hop is checked against the grants.
      for (var hops = 0; ; hops++)
      {
        using var request = Request(message, method, url, first);
        using var response = await engine.Handlers.Client.SendAsync(request);
        var location = response.Headers.Location;
        if ((int)response.StatusCode is 301 or 302 or 303 or 307 or 308 && location is not null)
        {
          if (hops == 20) { Refuse(id, "error", "fetch followed 20 redirects and stopped"); return; }
          if (Allowed(id, "net.fetch", new Uri(url, location).AbsoluteUri) is not { } next) return;
          if ((int)response.StatusCode is 301 or 302 or 303 && method != HttpMethod.Get && method != HttpMethod.Head) method = HttpMethod.Get;
          url = next;
          continue;
        }
        // An app's own HttpClient may follow redirects itself: its last hop must be granted too.
        var reached = response.RequestMessage?.RequestUri ?? url;
        if (reached != url && Allowed(id, "net.fetch", reached.AbsoluteUri) is null) return;
        var data = await response.Content.ReadAsByteArrayAsync();
        var text = Text(data);
        var headers = response.Headers.Concat(response.Content.Headers).SelectMany(header => header.Value.Select(value => new List<string> { header.Key, value })).ToList();
        var fetched = new Fetched((int)response.StatusCode, response.ReasonPhrase ?? "", reached.AbsoluteUri, headers, text, text is null ? Convert.ToBase64String(data) : null);
        Answer(id, true, Json(fetched));
        return;
      }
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

  /// <summary>One hop's request. A redirect that turned it into a GET drops the body, and one to another origin drops Authorization, as fetch does.</summary>
  private static HttpRequestMessage Request(Outgoing message, HttpMethod method, Uri url, Uri first)
  {
    var request = new HttpRequestMessage(method, url);
    if (method.Method == (message.Method ?? "GET").ToUpperInvariant())
    {
      if (message.Bytes is { } bytes) request.Content = new ByteArrayContent(Convert.FromBase64String(bytes));
      else if (message.Body is { } body) request.Content = new StringContent(body);
    }
    var sameOrigin = Uri.Compare(url, first, UriComponents.SchemeAndServer, UriFormat.Unescaped, StringComparison.OrdinalIgnoreCase) == 0;
    foreach (var pair in message.Headers ?? [])
    {
      if (pair is not [var name, var value] || (!sameOrigin && name.Equals("Authorization", StringComparison.OrdinalIgnoreCase))) continue;
      if (request.Headers.TryAddWithoutValidation(name, value) || request.Content is not { } content) continue;
      // Replaces StringContent's own text/plain.
      content.Headers.Remove(name);
      content.Headers.TryAddWithoutValidation(name, value);
    }
    return request;
  }

  /// <summary>The body as text without its byte order mark, as fetch reads it, or null when it isn't UTF-8.</summary>
  private static string? Text(byte[] data)
  {
    var start = data.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? 3 : 0;
    try
    {
      return StrictUtf8.GetString(data, start, data.Length - start);
    }
    catch (DecoderFallbackException)
    {
      return null;
    }
  }
}

/// <summary>A response: its body as text, or as base64 in Bytes when it isn't UTF-8.</summary>
internal sealed record Fetched(int Status, string StatusText, string Url, List<List<string>> Headers, string? Body, string? Bytes);
