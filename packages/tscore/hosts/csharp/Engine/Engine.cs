using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace TSCore;

/// <summary>Runs a compiled core on one thread of its own. Every call into the core happens there; I/O goes to the handlers.</summary>
public sealed partial class Engine(string name, IEnumerable<string> grants, Handlers handlers, ICoreLibrary library, IReadOnlyDictionary<string, long>? budgets = null, IEnumerable<string>? kept = null)
{
  public enum ValueKind { State, Event }

  /// <summary>Gets each changed value and event of one model (0 is the core's own), on the UI thread, with the echo of the input that made it.</summary>
  public delegate void Listener(ValueKind kind, string name, string value, long echo);

  /// <summary>A turn longer than this is logged with what it was handling. The core isn't stopped: native code can't be.</summary>
  private static readonly TimeSpan TurnBudget = TimeSpan.FromMilliseconds(100);

  /// <summary>Calls waiting on a turn that has run this long fail as timeout, so the UI keeps going while the core is stuck.</summary>
  private static readonly TimeSpan StuckAfter = TimeSpan.FromSeconds(10);

  private static readonly HashSet<string> Running = [];

  public string Name { get; } = name;
  public Handlers Handlers { get; } = handlers;

  /// <summary>Where the core's app:/ files, key-value files and kept values live.</summary>
  internal string Folder { get; } = Path.GetFullPath(Path.Combine(handlers.Storage, "tscore", name));

  internal Grants Grants { get; } = new(grants);

  private readonly IReadOnlyDictionary<string, long> budgets = budgets ?? new Dictionary<string, long>();
  private readonly Keeper keeper = new(Path.Combine(handlers.Storage, "tscore", name, "kept"), kept ?? []);
  private readonly ConcurrentDictionary<long, Waiting> calls = new();
  private readonly ConcurrentDictionary<long, Listener> listeners = new();
  private readonly ConcurrentDictionary<string, NativeHandler> providers = new();
  private readonly ConcurrentDictionary<(int Generation, long Id), CancellationTokenSource> natives = new();

  /// <summary>Guards the inbox and what a new core is told, so a core gets each once.</summary>
  private readonly object gate = new();
  private readonly LinkedList<Inbound> inbox = [];

  /// <summary>The last successful call of each function marked replay, in the order they were made, to make again in a reloaded core.</summary>
  private readonly List<(string Function, string Arguments)> replays = [];

  /// <summary>Open screen models and their inputs' last values, to open them again in a reloaded core.</summary>
  private readonly SortedDictionary<long, Opened> opened = [];
  private readonly Dictionary<string, string> states = [];
  private bool? active, online;
  private bool following;

  /// <summary>Counts dev reloads. Answers from an older core's I/O and native calls carry its generation and are dropped.</summary>
  private int generation;

  /// <summary>The compiled core is a stand-in with nothing in it: the core runs in tscore dev.</summary>
  private bool standIn;
  private ICoreLibrary library = library;
  private Thread? thread;

  /// <summary>The values and events of the turn so far, on the core's thread.</summary>
  private List<Delivery> delivering = [];

  private SynchronizationContext? ui;
  private long lastCall, lastModel, lastSeq, turnStarted;
  private IO? io;
  private Timer? watchdog;

  /// <summary>Gives the core's listener the values kept on the last run, then starts the core's thread. Call it on the UI thread, after listening and providing the native interfaces.</summary>
  public void Start() => Start(StartThread);

  private void Start(Action run)
  {
    lock (Running)
    {
      if (!Running.Add(Name)) throw new InvalidOperationException($"The {Name} core is already running: make one when the app starts and share it with every window");
    }
    ui = SynchronizationContext.Current;
    io = new IO(this, 0);
    if (listeners.TryGetValue(0, out var core))
    {
      foreach (var (key, value) in keeper.Kept) core(ValueKind.State, key, value, 0);
    }
    PostDevice();
    run();
    watchdog = new Timer(_ => FailStuckCalls(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
    WatchNetwork();
    WatchTimeZone();
  }

  /// <summary>Answers the core that asked: after a dev reload, the old core's I/O and native calls go nowhere. More answers may follow when more is true.</summary>
  internal void Answer(int asked, long id, bool ok, string value, bool more = false)
  {
    lock (gate)
    {
      if (asked == generation) Post(Bytes(new AnswerMessage(id, ok, value, more ? true : null)));
    }
  }

  internal void Refuse(int asked, long id, string code, string message) =>
    Answer(asked, id, false, JsonSerializer.Serialize(new Refusal(code, message), HostJson.Wire.Refusal));

  internal void Log(string level, string text) => Trace.WriteLine($"[{Name}] {level}: {text}");

  private void Post(string message) => Post(Encoding.UTF8.GetBytes(message));

  private void Post(byte[] message, TimeSpan? budget = null, long? call = null, bool kept = false) =>
    Add(new Inbound.ToCore(message, budget ?? TurnBudget, call, kept));

  private void Add(Inbound item)
  {
    lock (gate)
    {
      inbox.AddLast(item);
      Monitor.PulseAll(gate);
    }
  }

  private static byte[] Bytes<T>(T message) => JsonSerializer.SerializeToUtf8Bytes(message, (JsonTypeInfo<T>)HostJson.Wire.GetTypeInfo(typeof(T))!);

  private void OnUi(Action action)
  {
    if (ui is null) action();
    else ui.Post(static state => ((Action)state!)(), action);
  }

  /// <summary>What the core's thread handles next.</summary>
  private abstract record Inbound
  {
    /// <summary>A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.</summary>
    public sealed record ToCore(byte[] Message, TimeSpan Budget, long? Call, bool Kept) : Inbound;

    /// <summary>A turn's lines from a core running in tscore dev.</summary>
    public sealed record FromCore(List<string> Lines) : Inbound;
  }
}
