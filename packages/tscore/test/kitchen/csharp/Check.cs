using System.Runtime.CompilerServices;
using Kitchen;
using TSCore;

var storage = args[0];
// A UI thread of its own, as WinUI has: values, events and native calls arrive here.
var ui = new Pump();
SynchronizationContext.SetSynchronizationContext(ui);
var core = new KitchenCore(new FakeDevice(), new Handlers { Storage = storage });
Console.WriteLine($"kept at start: {core.Notes.Count}");
if (args.Length > 1 && args[1] == "again") return;
var run = Check(core);
ui.RunUntil(run);
await run;
Console.WriteLine("done");
if (args.Length > 1 && args[1] == "linger") ui.RunUntil(Task.Delay(TimeSpan.FromSeconds(20)));

static async Task Check(KitchenCore core)
{
  var pending = new List<bool>();
  core.AddNoteStatus.PropertyChanged += (_, change) => pending.Add(change.PropertyName == "Pending" && core.AddNoteStatus.Pending);
  await core.OpenAsync("kitchen");
  var note = await core.AddNoteAsync("Milk");
  await Until("addNote returns and count follows", () => note.Title == "Milk" && core.Count == 1);
  await Until("pending goes true, then back to false", () => pending.SequenceEqual([true, false]) && !core.AddNoteStatus.Pending);

  var changed = new List<string>();
  using (var screen = core.NotesScreen(Filter.All))
  {
    screen.PropertyChanged += (_, change) => changed.Add(change.PropertyName!);
    await Until("a model opens and gets its values", () => screen.View is not null && screen.Chosen == Filter.All);
    screen.Text = "zzz";
    await Until("an input changes at once and derived values follow", () => screen.Text == "zzz" && screen.CanClear && screen.View == new ListView.Empty(true));
    foreach (var letter in "abcdef") screen.Text += letter;
    await Until("fast typing isn't overwritten by echoes", () => screen.Text == "zzzabcdef");
    var cleared = First(screen.Cleared);
    await Task.Delay(20);
    await screen.ClearAsync();
    await Until("a model action runs and its event arrives", () => screen.Text == "");
    Console.WriteLine($"cleared: {await cleared}");
    screen.Text = "Mi";
    await Until("a list view", () => screen.View is ListView.List { Rows.Count: 1 });
    await Until("PropertyChanged is raised", () => changed.Contains("View") && changed.Contains("CanClear"));
  }

  var slow = core.UnlockAsync("slow");
  await Task.Delay(50);
  var fast = await core.UnlockAsync("fast");
  try
  {
    await slow;
    Fail("the older latest call should fail");
  }
  catch (CoreError error)
  {
    Console.WriteLine($"ok: older latest call failed as {error.Code}; newer answered {fast}; failure stays {core.UnlockStatus.Failure?.Code ?? "null"}");
  }

  await core.WatchPlacesAsync();
  await Task.Delay(100);
  var place = await core.WhereAsync();
  if (place != new Place(3, 4)) Fail($"place {place}");
  Console.WriteLine($"ok: stream's last place {place}");
  foreach (var url in new[] { "https://example.com/api/../admin", "https://example.com/api/%2E%2E/admin", "https://example.com/apix" })
    if (await core.ReachAsync(url) != "refused") Fail($"{url} wasn't refused");
  Console.WriteLine("ok: grants refuse URLs outside them");
  var cached = await core.CachedAsync();
  if (cached != "1 1 2 retried 7 collected") Fail($"TanStack Query answered {cached}");
  Console.WriteLine("ok: TanStack Query caches, invalidates, retries, observes and collects");
  var stored = await core.StorageAsync();
  if (stored != "a b,theme/dark,é% | {\"a b\":\"2\",\"missing\":null} | null | 0 | 0.1.254.255 2 4 | 255.216.0.128 | hello again | a,note.txt | null | note.txt | 0 | refused") Fail($"storage answered {stored}");
  Console.WriteLine("ok: kv keys, blobs and files");
  var x25519 = OperatingSystem.IsWindows() ? "x25519 ok" : "x25519 NotSupportedError: This host has no X25519";
  var crypto = await core.CryptographyAsync();
  if (crypto != $"sha ok ok ok ok | hmac ok true false 128 | gcm ok hello OperationError | pbkdf2 ok | hkdf ok AES-GCM | ecdsa true true false true ok ok | ecdh ok ok true | ed25519 NotSupportedError: This host has no Ed25519 | {x25519} | rsa ok true true true | jose ok true true") Fail($"crypto answered {crypto}");
  Console.WriteLine("ok: crypto.subtle matches the known answers");
  var platform = await core.PlatformAsync();
  if (platform != $"{(OperatingSystem.IsWindows() ? "windows" : "macos")} told") Fail($"platform {platform}");
  Console.WriteLine($"ok: platform {platform}");

  await core.RunBackgroundAsync("sync", TimeSpan.FromSeconds(2));
  await Until("a background task ran", () => core.Notes.LastOrDefault()?.Title == "from the background");
  await Until("the core heard the network", () => core.Online);
  core.SetActive(false);
  await Until("the core heard the app go to the back", () => !core.Active);
  core.SetActive(true);
  await Until("the core heard the app come back", () => core.Active);
}

static async Task<T> First<T>(IAsyncEnumerable<T> values)
{
  await foreach (var value in values) return value;
  throw new InvalidOperationException("no value");
}

static async Task Until(string what, Func<bool> ok)
{
  for (var i = 0; i < 300; i++)
  {
    if (ok())
    {
      Console.WriteLine($"ok: {what}");
      return;
    }
    await Task.Delay(10);
  }
  Fail(what);
}

static void Fail(string what)
{
  Console.WriteLine($"FAILED: {what}");
  Environment.Exit(1);
}

sealed class FakeDevice : IDevice
{
  public async Task<bool> UnlockAsync(string reason, CancellationToken cancellation)
  {
    await Task.Delay(reason == "slow" ? 300 : 10, cancellation);
    return true;
  }

  public void Vibrate(double ms) => Console.WriteLine($"vibrate {ms}");

  public async IAsyncEnumerable<Place> Places([EnumeratorCancellation] CancellationToken cancellation)
  {
    yield return new Place(1, 2);
    await Task.Yield();
    yield return new Place(3, 4);
  }
}

/// <summary>A single-threaded SynchronizationContext: what it's posted runs on the thread that calls RunUntil.</summary>
sealed class Pump : SynchronizationContext
{
  private readonly System.Collections.Concurrent.BlockingCollection<(SendOrPostCallback, object?)> queue = [];

  public override void Post(SendOrPostCallback callback, object? state) => queue.Add((callback, state));

  public void RunUntil(Task task)
  {
    while (!task.IsCompleted)
    {
      if (queue.TryTake(out var item, 20)) item.Item1(item.Item2);
    }
  }
}
