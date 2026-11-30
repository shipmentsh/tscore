using System.Net.Sockets;

namespace TSCore;

internal sealed partial class IO
{
  private async Task Fetch(long id, Outgoing message)
  {
    if (Allowed(id, "net.fetch", message.Url) is not { } url) return;
    try
    {
      using var request = new HttpRequestMessage(HttpMethod.Parse(message.Method ?? "GET"), url);
      if (message.Body is { } body) request.Content = new StringContent(body);
      foreach (var pair in message.Headers ?? [])
      {
        if (pair is not [var name, var value] || request.Headers.TryAddWithoutValidation(name, value) || request.Content is not { } content) continue;
        // Replaces StringContent's own text/plain.
        content.Headers.Remove(name);
        content.Headers.TryAddWithoutValidation(name, value);
      }
      using var response = await engine.Handlers.Client.SendAsync(request);
      var text = await response.Content.ReadAsStringAsync();
      var headers = response.Headers.Concat(response.Content.Headers).Select(header => new List<string> { header.Key, string.Join(", ", header.Value) }).ToList();
      Answer(id, true, Json(new Fetched((int)response.StatusCode, response.ReasonPhrase ?? "", response.RequestMessage?.RequestUri?.ToString() ?? url.ToString(), headers, text)));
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
}

internal sealed record Fetched(int Status, string StatusText, string Url, List<List<string>> Headers, string Body);
