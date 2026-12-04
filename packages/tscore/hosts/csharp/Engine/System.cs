using System.Globalization;
using System.Net.NetworkInformation;
using System.Reflection;

namespace TSCore;

public sealed partial class Engine
{
  private static readonly string Platform = OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsMacOS() ? "macos" : "linux";

  /// <summary>The app's version, without the source revision the SDK adds after a +.</summary>
  private static readonly string AppVersion =
    Assembly.GetEntryAssembly()?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "";

  private string locale = "", timeZone = "";

  /// <summary>Tells the core when the app's window is hidden or shown, from its VisibilityChanged. Shown again, it also checks the time zone, for systems that don't announce a change.</summary>
  public void SetActive(bool active)
  {
    lock (gate)
    {
      if ((this.active ?? true) == active) return;
      this.active = active;
      Post(Bytes(new SystemMessage(-1, active, null)));
    }
    if (active) TellTimeZone();
  }

  /// <summary>Tells the core when the person changes the time zone. Windows announces it; a process keeps the language it started with.</summary>
  private void WatchTimeZone()
  {
#if WINDOWS
    Microsoft.Win32.SystemEvents.TimeChanged += (_, _) => TellTimeZone();
#endif
  }

  private void TellTimeZone()
  {
    TimeZoneInfo.ClearCachedData();
    var zone = Region().TimeZone;
    lock (gate)
    {
      if (zone == timeZone) return;
      timeZone = zone;
      Post(Bytes(new SystemMessage(-1, null, null, TimeZone: zone)));
    }
  }

  /// <summary>What the device is, for the core as it starts.</summary>
  private void PostDevice()
  {
    lock (gate)
    {
      (locale, timeZone) = Region();
      Post(Bytes(Device()));
    }
  }

  /// <summary>Everything the device has said, for the core as it starts and after a dev reload.</summary>
  private SystemMessage Device() => new(-1, active, online, Platform, AppVersion, locale, timeZone);

  /// <summary>The person's language as a BCP 47 tag, and their time zone's IANA name.</summary>
  private static (string Locale, string TimeZone) Region()
  {
    var name = CultureInfo.CurrentUICulture.Name;
    var zone = TimeZoneInfo.Local;
    var iana = zone.HasIanaId ? zone.Id : TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, out var converted) ? converted : zone.Id;
    return (name == "" ? "und" : name, iana);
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
