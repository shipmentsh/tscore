using System.Net.NetworkInformation;

namespace TSCore;

public sealed partial class Engine
{
  /// <summary>Tells the core when the app's window is hidden or shown, from its VisibilityChanged.</summary>
  public void SetActive(bool active)
  {
    lock (gate)
    {
      this.active = active;
      Post(Bytes(new SystemMessage(-1, active, null)));
    }
  }

  /// <summary>Tells the core when the network goes and comes back.</summary>
  private void WatchNetwork()
  {
    PostOnline(NetworkInterface.GetIsNetworkAvailable());
    NetworkChange.NetworkAvailabilityChanged += (_, change) => PostOnline(change.IsAvailable);
  }

  private void PostOnline(bool online)
  {
    lock (gate)
    {
      this.online = online;
      Post(Bytes(new SystemMessage(-1, null, online)));
    }
  }
}
