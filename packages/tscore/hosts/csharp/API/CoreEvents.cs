using System.Collections.Concurrent;
using System.Threading.Channels;

namespace TSCore;

/// <summary>Things that happen once each. Each await foreach gets every event sent after it starts.</summary>
public sealed class CoreEvents<T> : IAsyncEnumerable<T>
{
  private readonly ConcurrentDictionary<Channel<T>, bool> listeners = new();

  public async IAsyncEnumerator<T> GetAsyncEnumerator(CancellationToken cancellationToken = default)
  {
    var channel = Channel.CreateUnbounded<T>();
    listeners[channel] = true;
    try
    {
      await foreach (var value in channel.Reader.ReadAllAsync(cancellationToken)) yield return value;
    }
    finally
    {
      listeners.TryRemove(channel, out _);
    }
  }

  public void Send(T value)
  {
    foreach (var listener in listeners.Keys) listener.Writer.TryWrite(value);
  }
}
