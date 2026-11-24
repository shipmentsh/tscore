using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using Windows.System;

namespace Hello;

public sealed partial class MainWindow : Window
{
  public HelloCore Core { get; } = App.Core;

  public MainWindow()
  {
    InitializeComponent();
    Run(ShowToken);
  }

  public static string LaunchesText(Launches? launches) =>
    launches is null ? "" : $"Launches: {launches.Count}, first {DateTimeOffset.FromUnixTimeMilliseconds((long)launches.First).LocalDateTime:G}";

  public static string ServerText(bool connected) => connected ? "Server: connected" : "Server: not connected";

  public static Visibility Hidden(bool connected) => connected ? Visibility.Collapsed : Visibility.Visible;

  private async void Run(Func<Task> work)
  {
    try
    {
      await work();
      FailureText.Text = "";
    }
    catch (Exception error)
    {
      FailureText.Text = error.ToString();
    }
  }

  private async Task ShowToken() => SavedToken.Text = $"Saved token: {await Core.TokenAsync() ?? "none"}";

  private void Greet(object sender, RoutedEventArgs e) => Run(async () =>
  {
    var greeting = await Core.GreetAsync(NameBox.Text);
    GreetingText.Text = $"{greeting.Text}: HTTP {greeting.Status}, {greeting.TookMs} ms";
  });

  private void NameKeyDown(object sender, KeyRoutedEventArgs e)
  {
    if (e.Key == VirtualKey.Enter) Greet(sender, e);
  }

  private void SaveToken(object sender, RoutedEventArgs e) => Run(async () =>
  {
    await Core.SaveTokenAsync(TokenBox.Text);
    TokenBox.Text = "";
    await ShowToken();
  });

  private void Connect(object sender, RoutedEventArgs e) => Run(() => Core.ConnectAsync("ws://localhost:3600"));

  private void SayKeyDown(object sender, KeyRoutedEventArgs e)
  {
    if (e.Key != VirtualKey.Enter) return;
    Run(async () =>
    {
      await Core.SayAsync(SayBox.Text);
      SayBox.Text = "";
    });
  }

  private void Fail(object sender, RoutedEventArgs e) => Run(Core.FailAsync);

  private void NewWindow(object sender, RoutedEventArgs e) => new MainWindow().Activate();
}
