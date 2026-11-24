using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace TSCore;

/// <summary>A core running in tscore dev: a loopback socket carrying JSON lines both ways, a blank line ending each of the core's turns. It ends when tscore dev has another to take its place, or stops.</summary>
internal sealed class DevCore : ICoreLibrary
{
  private static readonly string Id = Guid.NewGuid().ToString();
  private static string? refusal;

  private readonly TcpClient client;
  private readonly StreamReader reader;

  private DevCore(TcpClient client, StreamReader reader)
  {
    this.client = client;
    this.reader = reader;
  }

  /// <summary>Connects, when tscore dev is running and takes this app. With within ms, only when its core is ready by then.</summary>
  public static DevCore? Attach(Engine engine, string folder, IReadOnlyDictionary<string, string> api, int within)
  {
    var client = new TcpClient { NoDelay = true };
    try
    {
      if (Port(folder) is { } port)
      {
        client.Connect(IPAddress.Loopback, port);
        var app = new AttachedApp(Id, folder, api, "windows", "Windows", Environment.ProcessPath ?? engine.Name);
        client.GetStream().Write([.. JsonSerializer.SerializeToUtf8Bytes(new Attach(app), HostJson.Wire.Attach), (byte)'\n']);
        client.ReceiveTimeout = within;
        var reader = new StreamReader(client.GetStream(), Encoding.UTF8);
        var answer = JsonSerializer.Deserialize(reader.ReadLine() ?? "{}", HostJson.Wire.Attached);
        client.ReceiveTimeout = 0;
        if (answer?.Yes == true) return new(client, reader);
        if (answer?.Refused is { } refused && refused != refusal) engine.Log("error", $"tscore dev: {refused}");
        refusal = answer?.Refused;
      }
    }
    catch (Exception error) when (error is SocketException or IOException or JsonException)
    {
    }
    client.Dispose();
    return null;
  }

  private static int? Port(string folder)
  {
    var file = Path.Combine(folder, "dev");
    return File.Exists(file) && int.TryParse(File.ReadAllText(file).Split(' ')[0], out var port) ? port : null;
  }

  public ReadOnlySpan<byte> Start() => default;

  public ReadOnlySpan<byte> Receive(ReadOnlySpan<byte> message)
  {
    try
    {
      client.GetStream().Write([.. message, (byte)'\n']);
    }
    catch (Exception error) when (error is IOException or InvalidOperationException)
    {
      // Read ends too, and the next core is told again.
    }
    return default;
  }

  /// <summary>Gives each turn's lines until the core goes.</summary>
  public void Read(int generation, Action<int, List<string>> turn)
  {
    List<string> lines = [];
    try
    {
      while (reader.ReadLine() is { } line)
      {
        if (line != "") lines.Add(line);
        else
        {
          turn(generation, lines);
          lines = [];
        }
      }
    }
    catch (IOException)
    {
    }
    client.Dispose();
  }
}

internal sealed record AttachedApp(string Id, string Folder, IReadOnlyDictionary<string, string> Api, string Platform, string Device, string App);

internal sealed record Attach([property: System.Text.Json.Serialization.JsonPropertyName("attach")] AttachedApp App);

internal sealed record Attached([property: System.Text.Json.Serialization.JsonPropertyName("attached")] bool Yes = false, string? Refused = null);
