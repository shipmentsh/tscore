using System.ComponentModel;

namespace TSCore;

/// <summary>Whether an action is running and how its last call failed. Pending and Failure raise PropertyChanged, for x:Bind.</summary>
public sealed class ActionStatus : INotifyPropertyChanged
{
  private int running;

  public event PropertyChangedEventHandler? PropertyChanged;

  public bool Pending => Volatile.Read(ref running) > 0;

  /// <summary>The last call's failure, cleared when a call succeeds. A call a newer one replaced isn't a failure.</summary>
  public CoreError? Failure { get; private set; }

  public async Task<T> Track<T>(Func<Task<T>> call)
  {
    if (Interlocked.Increment(ref running) == 1) Changed(nameof(Pending));
    try
    {
      var value = await call();
      Fail(null);
      return value;
    }
    catch (CoreError error) when (error.Code != "cancelled")
    {
      Fail(error);
      throw;
    }
    finally
    {
      if (Interlocked.Decrement(ref running) == 0) Changed(nameof(Pending));
    }
  }

  public Task Track(Func<Task> call) => Track(async () =>
  {
    await call();
    return true;
  });

  private void Fail(CoreError? error)
  {
    if (Failure == error) return;
    Failure = error;
    Changed(nameof(Failure));
  }

  private void Changed(string property) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(property));
}
