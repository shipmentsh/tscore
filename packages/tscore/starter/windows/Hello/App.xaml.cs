using Microsoft.UI.Xaml;

namespace Hello;

public partial class App : Application
{
  /// <summary>The app's one core, shared by every window.</summary>
  public static HelloCore Core { get; private set; } = null!;

  public App() => InitializeComponent();

  protected override void OnLaunched(LaunchActivatedEventArgs args)
  {
    Core = new HelloCore();
    new MainWindow().Activate();
  }
}
