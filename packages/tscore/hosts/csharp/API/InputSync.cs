namespace TSCore;

/// <summary>An input's place in the echo rule: the core's echoes are already on screen, and its own changes wait until every edit is acknowledged.</summary>
public sealed class InputSync
{
  private long sent, acknowledged;

  public void Send(long seq) => sent = seq;

  /// <summary>Whether a value from the core should replace the local one.</summary>
  public bool Accepts(long echo)
  {
    if (echo > 0)
    {
      acknowledged = Math.Max(acknowledged, echo);
      return false;
    }
    return acknowledged >= sent;
  }
}
