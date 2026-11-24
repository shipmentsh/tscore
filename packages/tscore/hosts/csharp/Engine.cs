using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Threading.Channels;

namespace TSCore;

/// <summary>A compiled core's two turns. Each gives what the core sent during it, valid until the next call.</summary>
public interface ICoreLibrary
{
  ReadOnlySpan<byte> Start();
  ReadOnlySpan<byte> Receive(ReadOnlySpan<byte> message);
}

/// <summary>A core compiled to a native library, such as hello.dll beside the app, through its two exports.</summary>
public sealed unsafe class NativeCore : ICoreLibrary
{
  private readonly delegate* unmanaged<byte**, nuint> start;
  private readonly delegate* unmanaged<byte*, nuint, byte**, nuint> receive;

  /// <summary>Loads the library as a DllImport in the assembly would.</summary>
  public NativeCore(string name, Assembly assembly)
  {
    var library = NativeLibrary.Load(name, assembly, null);
    start = (delegate* unmanaged<byte**, nuint>)NativeLibrary.GetExport(library, $"{name}_start_turn");
    receive = (delegate* unmanaged<byte*, nuint, byte**, nuint>)NativeLibrary.GetExport(library, $"{name}_receive_turn");
  }

  public ReadOnlySpan<byte> Start()
  {
    byte* output;
    var length = start(&output);
    return new(output, (int)length);
  }

  public ReadOnlySpan<byte> Receive(ReadOnlySpan<byte> message)
  {
    fixed (byte* bytes = message)
    {
      byte* output;
      var length = receive(bytes, (nuint)message.Length, &output);
      return new(output, (int)length);
    }
  }
}

/// <summary>An error thrown in the core: its name, message, code and TypeScript stack.</summary>
public sealed class CoreError(string code, string name, string message, string stack) : Exception(message)
{
  /// <summary>For native implementations: fail a call with a code the core can tell apart, such as refused or cancelled.</summary>
  public CoreError(string code, string message) : this(code, "CoreError", message, "") { }

  /// <summary>offline, timeout, refused, invalid, cancelled, error, or the app's own code.</summary>
  public string Code { get; } = code;
  public string Name { get; } = name;
  public string CoreStack { get; } = stack;

  public override string ToString() => $"CoreError(code={Code}, name={Name}, message={Message}, stack={CoreStack})";
}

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

/// <summary>Runs a compiled core on one thread of its own. Every call into the core happens there; I/O goes to the handlers.</summary>
public sealed class Engine(string name, IEnumerable<string> grants, Handlers handlers, ICoreLibrary library, IReadOnlyDictionary<string, long>? budgets = null, IEnumerable<string>? kept = null)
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

  /// <summary>For debug builds: runs the core in tscore dev while it's running, and the compiled one when it isn't as the app starts. api is the exports this build was made with, which the core there must have.</summary>
  public void Start(string folder, IReadOnlyDictionary<string, string> api)
  {
    following = true;
    Start(() => new Thread(() => Follow(folder, api)) { Name = $"{Name} dev", IsBackground = true }.Start());
  }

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
    run();
    watchdog = new Timer(_ => FailStuckCalls(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
    PostOnline(NetworkInterface.GetIsNetworkAvailable());
    NetworkChange.NetworkAvailabilityChanged += (_, change) => PostOnline(change.IsAvailable);
  }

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

  /// <summary>Calls an exported function, or a screen model's action, with its arguments as a JSON array, and returns its JSON result.</summary>
  public async Task<string> CallAsync(string function, string arguments, long model = 0)
  {
    var id = Interlocked.Increment(ref lastCall);
    var reply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
    try
    {
      lock (gate)
      {
        calls[id] = new(function, arguments, reply);
        Post(Bytes(new CallMessage(id, function, model == 0 ? null : model, arguments)), budgets.TryGetValue(function, out var ms) ? TimeSpan.FromMilliseconds(ms) : null, id, kept: true);
      }
      return await reply.Task.ConfigureAwait(false);
    }
    finally
    {
      calls.TryRemove(id, out _);
    }
  }

  /// <summary>Follows the values and events of the core (model 0) or of a screen model.</summary>
  public void Listen(long model, Listener listener) => listeners[model] = listener;

  /// <summary>Opens a screen model, follows its values and events, and gives its id.</summary>
  public long Open(string model, string arguments, Listener listener)
  {
    var id = Interlocked.Increment(ref lastModel);
    listeners[id] = listener;
    lock (gate)
    {
      opened[id] = new(model, arguments, []);
      Post(Bytes(new OpenMessage(-1, model, id, arguments)));
    }
    return id;
  }

  /// <summary>The screen closed: the core stops its model's values. Releasing again does nothing.</summary>
  public void Release(long model)
  {
    if (!listeners.TryRemove(model, out _)) return;
    lock (gate)
    {
      opened.Remove(model);
      Post($"{{\"id\":-1,\"release\":{model}}}");
    }
  }

  /// <summary>Sends an input's new value as JSON and gives the number its echo will carry.</summary>
  public long SetInput(string name, string value, long model = 0)
  {
    var seq = Interlocked.Increment(ref lastSeq);
    lock (gate)
    {
      if (opened.TryGetValue(model, out var screen)) screen.Inputs[name] = value;
      Post(Bytes(new InputMessage(-1, name, model, value, seq)), kept: model == 0);
    }
    return seq;
  }

  /// <summary>Registers the app's implementation of a native interface the core calls, by the id it passed to native().</summary>
  public void Provide(string native, NativeHandler handler) => providers[native] = handler;

  /// <summary>Tells the core when the app's window is hidden or shown, from its VisibilityChanged.</summary>
  public void SetActive(bool active)
  {
    lock (gate)
    {
      this.active = active;
      Post(Bytes(new SystemMessage(-1, active, null)));
    }
  }

  /// <summary>Wakes the core for a background task the app scheduled, and fails as timeout if it isn't done in time.</summary>
  public async Task RunBackgroundAsync(string task, TimeSpan within)
  {
    try
    {
      await CallAsync("tscore.background", Arguments(JsonSerializer.Serialize(task, HostJson.Wire.String))).WaitAsync(within);
    }
    catch (TimeoutException)
    {
      throw new CoreError("timeout", $"{task} didn't finish within {within}");
    }
  }

  public static string Arguments(params ReadOnlySpan<string> values) => $"[{string.Join(",", values)}]";

  /// <summary>Logs a value the generated API couldn't decode; the last good value stays.</summary>
  public void Report(Exception error, string value) => Log("error", $"{value} couldn't be read: {error.Message}");

  /// <summary>Answers a request the core made. More answers may follow when more is true.</summary>
  /// <summary>Answers the core that asked: after a dev reload, the old core's I/O and native calls go nowhere.</summary>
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

  private void PostOnline(bool online)
  {
    lock (gate)
    {
      this.online = online;
      Post(Bytes(new SystemMessage(-1, null, online)));
    }
  }

  private void OnUi(Action action)
  {
    if (ui is null) action();
    else ui.Post(static state => ((Action)state!)(), action);
  }

  private void StartThread()
  {
    var (core, mine) = (library, generation);
    thread = new Thread(() => Run(core, mine), 8 * 1024 * 1024) { Name = $"{Name} core", IsBackground = true };
    thread.Start();
  }

  private void Run(ICoreLibrary library, int mine)
  {
    HandleTurn(library.Start());
    if (standIn)
    {
      // It has nothing to run, so what's for the core waits here for tscore dev's.
      Log("info", "this build's core runs in tscore dev: waiting for it");
      lock (gate)
      {
        while (generation == mine) Monitor.Wait(gate);
      }
      return;
    }
    while (Next(mine) is { } item)
    {
      if (item is Inbound.FromCore(var lines))
      {
        foreach (var line in lines) Handle(Encoding.UTF8.GetBytes(line));
        Deliver();
        continue;
      }
      var (message, budget, _, _) = (Inbound.ToCore)item;
      var started = Stopwatch.GetTimestamp();
      Interlocked.Exchange(ref turnStarted, started);
      var sent = library.Receive(message);
      Interlocked.Exchange(ref turnStarted, 0);
      var took = Stopwatch.GetElapsedTime(started);
      if (took > budget) Log("warn", $"a turn took {took.TotalMilliseconds:0} ms, past its {budget.TotalMilliseconds:0} ms budget, handling {Encoding.UTF8.GetString(message.AsSpan(0, Math.Min(message.Length, 120)))}");
      HandleTurn(sent);
    }
  }

  /// <summary>Waits for what the core handles next, and gives nothing once another core takes its place.</summary>
  private Inbound? Next(int mine)
  {
    lock (gate)
    {
      while (inbox.Count == 0 && generation == mine) Monitor.Wait(gate);
      if (generation != mine) return null;
      var item = inbox.First!.Value;
      inbox.RemoveFirst();
      return item;
    }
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

  /// <summary>Stops the core's thread after its turn, fails the calls it had, and closes its I/O. Calls it never got wait for the next core.</summary>
  private void Suspend()
  {
    var ended = generation;
    lock (gate)
    {
      generation++;
      Monitor.PulseAll(gate);
    }
    thread?.Join();
    thread = null;
    List<Waiting> had = [];
    lock (gate)
    {
      KeepWaiting();
      var waiting = inbox.OfType<Inbound.ToCore>().Select(item => item.Call ?? 0).ToHashSet();
      foreach (var id in calls.Keys)
      {
        if (!waiting.Contains(id) && calls.TryRemove(id, out var call)) had.Add(call);
      }
    }
    OnUi(() =>
    {
      foreach (var (key, stop) in natives)
      {
        if (key.Generation == ended) stop.Cancel();
      }
    });
    foreach (var call in had) call.Reply.TrySetException(new CoreError("reload", "The core reloaded during this call"));
    io!.Stop();
  }

  /// <summary>Starts a core with what the last one had ahead of what's waiting: its state values, the device's news, the calls to make again and the open screen models.</summary>
  private void Resume(ICoreLibrary next)
  {
    library = next;
    standIn = false;
    lock (gate)
    {
      io = new IO(this, generation);
      List<byte[]> first = [Bytes(new RestoreMessage(0, states))];
      if (active is not null || online is not null) first.Add(Bytes(new SystemMessage(-1, active, online)));
      first.AddRange(replays.Select(call => Bytes(new CallMessage(-1, call.Function, null, call.Arguments))));
      foreach (var (id, screen) in opened)
      {
        first.Add(Bytes(new OpenMessage(-1, screen.Model, id, screen.Arguments)));
        first.AddRange(screen.Inputs.Select(input => Bytes(new InputMessage(-1, input.Key, id, input.Value, 0))));
      }
      // What was posted meanwhile for an open model is in there already.
      KeepWaiting();
      foreach (var message in Enumerable.Reverse(first)) inbox.AddFirst(new Inbound.ToCore(message, TurnBudget, null, false));
    }
    StartThread();
  }

  private void KeepWaiting()
  {
    foreach (var item in inbox.ToArray())
    {
      if (item is not Inbound.ToCore { Kept: true }) inbox.Remove(item);
    }
  }

  /// <summary>Handles what the core sent during a turn: each message is a kind byte (0 sent, 1 panic), a 4-byte length and its bytes.</summary>
  private void HandleTurn(ReadOnlySpan<byte> sent)
  {
    while (sent.Length >= 5)
    {
      var length = BinaryPrimitives.ReadInt32BigEndian(sent[1..]);
      var bytes = sent.Slice(5, length);
      if (sent[0] == 1) Log("fault", Encoding.UTF8.GetString(bytes));
      else Handle(bytes);
      sent = sent[(5 + length)..];
    }
    Deliver();
  }

  // On the core's thread, after a turn.
  private void Handle(ReadOnlySpan<byte> bytes)
  {
    Outgoing message;
    try
    {
      message = JsonSerializer.Deserialize(bytes, HostJson.Wire.Outgoing)!;
    }
    catch (JsonException error)
    {
      Log("fault", $"unreadable message from the core: {error.Message}");
      return;
    }
    switch (message.Op)
    {
      case "state" or "event":
        Queue(message);
        break;
      case "reply":
        Deliver();
        if (calls.TryRemove(message.Id, out var replied))
        {
          if (message.Replay == true) Remember(replied);
          replied.Reply.TrySetResult(message.Value ?? "null");
        }
        break;
      case "fail":
        Deliver();
        if (message.Id == -1) Log("error", $"a call made again after the reload failed: {message.Error?.Message}");
        if (calls.TryRemove(message.Id, out var failed)) failed.Reply.TrySetException(Failure(message.Error));
        break;
      case "native":
        Deliver();
        Native(message);
        break;
      case "native.stop":
        var target = message.Target ?? 0;
        var asking = generation;
        OnUi(() => { if (natives.TryGetValue((asking, target), out var stop)) stop.Cancel(); });
        break;
      case "standin":
        standIn = true;
        break;
      default:
        io!.Handle(message);
        break;
    }
  }

  private void Remember(Waiting call)
  {
    lock (gate)
    {
      replays.RemoveAll(made => made.Function == call.Function);
      replays.Add((call.Function, call.Arguments));
    }
  }

  private CoreError Failure(Failure? failure)
  {
    var error = failure is { } e ? new CoreError(e.Code, e.Name, e.Message, e.Stack) : new CoreError("error", "Error", "the core failed", "");
    if (error.CoreStack != "" && error.Code != "cancelled") Log("error", error.CoreStack);
    return error;
  }

  /// <summary>Holds a value or event until the turn ends, or until a reply or native call that should see it.</summary>
  private void Queue(Outgoing message)
  {
    if (message.Name is not { } name || message.Value is not { } value) return;
    var model = message.Model ?? 0;
    var kind = message.Op == "state" ? ValueKind.State : ValueKind.Event;
    if (kind == ValueKind.State && model == 0)
    {
      if (following) states[name] = value;
      keeper.Write(name, value);
    }
    delivering.Add(new(model, kind, name, value, message.Echo ?? 0));
  }

  /// <summary>Hands the queued values and events to their listeners in one post to the UI thread.</summary>
  private void Deliver()
  {
    if (delivering.Count == 0) return;
    var batch = delivering;
    delivering = [];
    OnUi(() => DeliverNow(batch));
  }

  private void DeliverNow(List<Delivery> batch)
  {
    foreach (var (model, kind, name, value, echo) in batch)
    {
      if (listeners.TryGetValue(model, out var listener)) listener(kind, name, value, echo);
    }
  }

  private void Native(Outgoing message)
  {
    var native = message.Name ?? "";
    if (!providers.TryGetValue(native, out var provider))
    {
      Log("error", $"the app hasn't provided the native interface {native}");
      if (message.Id != 0) Refuse(generation, message.Id, "invalid", $"The app hasn't provided {native}; pass an implementation when it makes the core");
      return;
    }
    var stop = new CancellationTokenSource();
    var asked = generation;
    if (message.Id != 0) natives[(asked, message.Id)] = stop;
    OnUi(() => _ = RunNative(message, provider, stop, asked));
  }

  /// <summary>Runs a native method on the UI thread and answers with its value, or each value of its stream. A notice (id 0) gets no answer.</summary>
  private async Task RunNative(Outgoing message, NativeHandler provider, CancellationTokenSource stop, int asked)
  {
    var id = message.Id;
    void Answer(bool ok, string value, bool more = false) => this.Answer(asked, id, ok, value, more);
    void Refuse(string code, string text) => this.Refuse(asked, id, code, text);
    try
    {
      var result = await provider(message.Method ?? "", NativeArguments.Parse(message.Args ?? "[]"), stop.Token);
      if (id == 0) return;
      if (result.Values is { } values)
      {
        await foreach (var value in values.WithCancellation(stop.Token)) Answer(true, value, more: true);
        Answer(true, "");
      }
      else Answer(true, result.Json ?? "null");
    }
    catch (OperationCanceledException)
    {
      if (id != 0) Answer(true, "");
    }
    catch (CoreError error)
    {
      if (id != 0) Refuse(error.Code, error.Message);
      else Log("error", $"{message.Name}.{message.Method} failed: {error.Message}");
    }
    catch (Exception error)
    {
      Log("error", $"{message.Name}.{message.Method} failed: {error}");
      if (id != 0) Refuse("error", error.Message);
    }
    finally
    {
      natives.TryRemove((asked, id), out _);
      stop.Dispose();
    }
  }

  /// <summary>Fails the calls waiting on a turn that has run past StuckAfter.</summary>
  private void FailStuckCalls()
  {
    var started = Interlocked.Read(ref turnStarted);
    if (started == 0 || Stopwatch.GetElapsedTime(started) < StuckAfter || calls.IsEmpty) return;
    Log("error", $"a turn has run past {StuckAfter}, so {calls.Count} waiting calls failed as timeout");
    foreach (var (id, call) in calls)
    {
      if (calls.TryRemove(id, out _)) call.Reply.TrySetException(new CoreError("timeout", $"{call.Function} waited on a turn that ran past {StuckAfter}"));
    }
  }

  private sealed record Waiting(string Function, string Arguments, TaskCompletionSource<string> Reply);

  private sealed record Opened(string Model, string Arguments, Dictionary<string, string> Inputs);

  /// <summary>What the core's thread handles next.</summary>
  private abstract record Inbound
  {
    /// <summary>A message for the core. A reloaded core gets a call its last one never got, and none of the rest: it's told again.</summary>
    public sealed record ToCore(byte[] Message, TimeSpan Budget, long? Call, bool Kept) : Inbound;

    /// <summary>A turn's lines from a core running in tscore dev.</summary>
    public sealed record FromCore(List<string> Lines) : Inbound;
  }

  private readonly record struct Delivery(long Model, ValueKind Kind, string Name, string Value, long Echo);
}

internal sealed record CallMessage(long Id, string Call, long? Model, string Args);

internal sealed record OpenMessage(long Id, string Open, long Model, string Args);

internal sealed record InputMessage(long Id, string Input, long Model, string Value, long Seq);

internal sealed record SystemMessage(long Id, bool? Active, bool? Online);

internal sealed record RestoreMessage(long Id, Dictionary<string, string> Restore);

internal sealed record AnswerMessage(long Id, bool Ok, string Value, bool? More);

internal sealed record Refusal(string Code, string Message);

internal sealed record ControlRequest(string? Call, string? Args, long? Model);

internal sealed record ControlReply(bool Ok, string? Value = null, string? Code = null, string? Message = null);

internal sealed record Failure(string Name, string Message, string Code, string Stack);

/// <summary>Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.</summary>
internal sealed record Outgoing(
  string Op,
  long Id = 0,
  string? Value = null,
  string? Name = null,
  long? Model = null,
  long? Echo = null,
  string? Args = null,
  Failure? Error = null,
  double? Ms = null,
  long? Target = null,
  string? Url = null,
  string? Method = null,
  List<List<string>>? Headers = null,
  string? Body = null,
  List<string>? Protocols = null,
  long? Socket = null,
  string? Data = null,
  int? Code = null,
  string? Reason = null,
  string? Path = null,
  long? Db = null,
  string? Sql = null,
  List<JsonElement>? Params = null,
  string? Level = null,
  string? Message = null,
  bool? Replay = null);

internal sealed record Fetched(int Status, string StatusText, string Url, List<List<string>> Headers, string Body);

internal sealed record News(string Type, string? Data = null, int? Code = null, string? Reason = null);

internal sealed record RunResult(long Changes, long LastInsertRowid);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(CallMessage))]
[JsonSerializable(typeof(OpenMessage))]
[JsonSerializable(typeof(InputMessage))]
[JsonSerializable(typeof(SystemMessage))]
[JsonSerializable(typeof(RestoreMessage))]
[JsonSerializable(typeof(AnswerMessage))]
[JsonSerializable(typeof(Attach))]
[JsonSerializable(typeof(Attached))]
[JsonSerializable(typeof(Refusal))]
[JsonSerializable(typeof(ControlRequest))]
[JsonSerializable(typeof(ControlReply))]
[JsonSerializable(typeof(Outgoing))]
[JsonSerializable(typeof(Fetched))]
[JsonSerializable(typeof(News))]
[JsonSerializable(typeof(RunResult))]
[JsonSerializable(typeof(JsonElement[]))]
[JsonSerializable(typeof(string))]
internal sealed partial class HostJson : JsonSerializerContext
{
  /// <summary>Escapes only what JSON needs, so quotes and non-ASCII text stay short: the core reads it, not a browser.</summary>
  public static HostJson Wire => field ??= new(new JsonSerializerOptions(Default.Options) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
}
