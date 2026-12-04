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
    VisibilityChanged += (_, args) => Core.SetActive(args.Visible);
  }

  private async void TitleKeyDown(object sender, KeyRoutedEventArgs e)
  {
    if (e.Key != VirtualKey.Enter) return;
    await Core.AddNoteAsync(TitleBox.Text);
    TitleBox.Text = "";
  }
}
