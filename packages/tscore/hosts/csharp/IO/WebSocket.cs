using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;

namespace TSCore;

internal sealed partial class IO
{
  private readonly ConcurrentDictionary<long, Connection> sockets = new();

  /// <summary>An open WebSocket and its last send: sends and the close go out one at a time, in order.</summary>
  private sealed class Connection(ClientWebSocket socket)
  {
    public ClientWebSocket Socket { get; } = socket;
    public Task Sending { get; set; } = Task.CompletedTask;
  }

  private async Task OpenSocket(long id, Outgoing message)
  {
    if (Allowed(id, "net.websocket", message.Url) is not { } url) return;
    var socket = new ClientWebSocket();
    sockets[id] = new Connection(socket);
    try
    {
      foreach (var protocol in message.Protocols ?? []) socket.Options.AddSubProtocol(protocol);
      foreach (var pair in message.Headers ?? []) if (pair is [var name, var value]) socket.Options.SetRequestHeader(name, value);
      await socket.ConnectAsync(url, engine.Handlers.Client, CancellationToken.None);
      News(id, new News("open"));
      await Listen(id, socket);
    }
    catch (Exception)
    {
      Closed(id, 1006, "");
    }
  }

  private async Task Listen(long id, ClientWebSocket socket)
  {
    var buffer = new byte[16 * 1024];
    var text = new MemoryStream();
    while (true)
    {
      var received = await socket.ReceiveAsync(buffer, CancellationToken.None);
      if (received.MessageType == WebSocketMessageType.Close)
      {
        Closed(id, (int?)socket.CloseStatus ?? 1005, socket.CloseStatusDescription ?? "");
        return;
      }
      text.Write(buffer, 0, received.Count);
      if (!received.EndOfMessage) continue;
      News(id, new News("message", Encoding.UTF8.GetString(text.GetBuffer(), 0, (int)text.Length)));
      text.SetLength(0);
    }
  }

  private void News(long id, News news) => Answer(id, true, Json(news), more: true);

  private void Closed(long id, int code, string reason)
  {
    if (!sockets.TryRemove(id, out var connection)) return;
    connection.Socket.Dispose();
    if (code == 1006) News(id, new News("error"));
    Answer(id, true, Json(new News("close", Code: code, Reason: reason)));
  }

  private void SendOnSocket(Outgoing message)
  {
    var id = message.Socket ?? 0;
    if (!sockets.TryGetValue(id, out var connection)) return;
    var data = new ArraySegment<byte>(Encoding.UTF8.GetBytes(message.Data ?? ""));
    connection.Sending = After(id, connection.Sending, () => connection.Socket.SendAsync(data, WebSocketMessageType.Text, true, CancellationToken.None));
  }

  private void CloseSocket(Outgoing message)
  {
    var id = message.Socket ?? 0;
    if (sockets.TryGetValue(id, out var connection)) connection.Sending = After(id, connection.Sending, () => Close(id, connection.Socket, message.Code ?? 1000, message.Reason ?? ""));
  }

  /// <summary>Runs a send or the close after the socket's earlier ones. A send that fails drops the connection.</summary>
  private async Task After(long id, Task before, Func<Task> next)
  {
    try
    {
      await before;
      await next();
    }
    catch (Exception)
    {
      Closed(id, 1006, "");
    }
  }

  /// <summary>Closes as the core asked, and tells it so even when the connection had already gone.</summary>
  private async Task Close(long id, ClientWebSocket socket, int code, string reason)
  {
    try
    {
      await socket.CloseOutputAsync((WebSocketCloseStatus)code, reason, CancellationToken.None);
    }
    catch (Exception)
    {
    }
    Closed(id, code, reason);
  }
}

internal sealed record News(string Type, string? Data = null, int? Code = null, string? Reason = null);
