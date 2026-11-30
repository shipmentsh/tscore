using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace TSCore;

public sealed partial class Engine
{
  /// <summary>For debug builds: tscore state and tscore call reach the core on a loopback port its name gives, as on the Mac.</summary>
  public void ServeControl()
  {
    var hash = 2166136261u;
    foreach (var b in Encoding.UTF8.GetBytes(Name)) hash = unchecked((hash ^ b) * 16777619);
    var listener = new TcpListener(IPAddress.Loopback, (int)(47000 + hash % 2000));
    try
    {
      listener.Start();
    }
    catch (SocketException error)
    {
      Log("info", $"tscore state is off: {error.Message}");
      return;
    }
    _ = Task.Run(async () =>
    {
      while (true) _ = AnswerControl(await listener.AcceptTcpClientAsync());
    });
  }

  /// <summary>Reads one JSON line, calls the core with it, and answers with one JSON line.</summary>
  private async Task AnswerControl(TcpClient client)
  {
    using var _ = client;
    try
    {
      var stream = client.GetStream();
      var reply = await ControlReplyTo(await new StreamReader(stream).ReadLineAsync());
      await stream.WriteAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(reply, HostJson.Wire.ControlReply) + "\n"));
    }
    catch (IOException)
    {
    }
  }

  private async Task<ControlReply> ControlReplyTo(string? line)
  {
    try
    {
      var request = JsonSerializer.Deserialize(line ?? "", HostJson.Wire.ControlRequest);
      if (request?.Call is not { } call) throw new JsonException();
      return new(true, await CallAsync(call, request.Args ?? "[]", request.Model ?? 0));
    }
    catch (CoreError error)
    {
      return new(false, Code: error.Code, Message: error.Message);
    }
    catch (JsonException)
    {
      return new(false, Code: "invalid", Message: "send one JSON line, like {\"call\":\"tscore.state\"}");
    }
  }
}

internal sealed record ControlRequest(string? Call, string? Args, long? Model);

internal sealed record ControlReply(bool Ok, string? Value = null, string? Code = null, string? Message = null);
