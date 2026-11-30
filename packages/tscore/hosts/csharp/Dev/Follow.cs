namespace TSCore;

public sealed partial class Engine
{
  /// <summary>For debug builds: runs the core in tscore dev while it's running, and the compiled one when it isn't as the app starts. api is the exports this build was made with, which the core there must have.</summary>
  public void Start(string folder, IReadOnlyDictionary<string, string> api)
  {
    following = true;
    Start(() => new Thread(() => Follow(folder, api)) { Name = $"{Name} dev", IsBackground = true }.Start());
  }

  /// <summary>Runs the core in tscore dev while there is one. Each is a connection: when it ends, the next takes its place.</summary>
  private void Follow(string folder, IReadOnlyDictionary<string, string> api)
  {
    var core = DevCore.Attach(this, folder, api, 1000);
    if (core is null) StartThread();
    while (true)
    {
      while (core is null)
      {
        Thread.Sleep(500);
        core = DevCore.Attach(this, folder, api, 0);
      }
      Suspend();
      Resume(core);
      core.Read(generation, (mine, lines) =>
      {
        lock (gate)
        {
          if (generation == mine) Add(new Inbound.FromCore(lines));
        }
      });
      Suspend();
      core = DevCore.Attach(this, folder, api, 0);
      if (core is null) Log("info", "tscore dev stopped: waiting for it");
    }
  }
}
