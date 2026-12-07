using System.Text.RegularExpressions;

namespace TSCore;

/// <summary>The capabilities the core's manifest names. A request for anything else is refused with the grant it needs.</summary>
internal sealed partial class Grants(IEnumerable<string> lines)
{
  private readonly HashSet<string> lines = [.. lines];

  /// <summary>Whether a grant of this kind names the URL, a path under it, or it with a query. A path with a . or .. segment, even percent-encoded, is never allowed.</summary>
  public bool AllowsUrl(string kind, string url) => !DotSegment().IsMatch(url.AsSpan(0, url.IndexOfAny(['?', '#']) is var end and >= 0 ? end : url.Length)) && lines.Any(line =>
  {
    if (!line.StartsWith($"{kind} ", StringComparison.Ordinal)) return false;
    var prefix = line[(kind.Length + 1)..];
    return url == prefix || url.StartsWith(prefix.EndsWith('/') ? prefix : $"{prefix}/", StringComparison.Ordinal) || url.StartsWith($"{prefix}?", StringComparison.Ordinal);
  });

  public bool Allows(string kind, string value) => lines.Contains($"{kind} {value}");

  /// <summary>Whether a grant of this kind names the app:/ path's folder or a folder above it.</summary>
  public bool AllowsFolder(string kind, string path) => lines.Any(line =>
  {
    if (!line.StartsWith($"{kind} ", StringComparison.Ordinal)) return false;
    var folder = line[(kind.Length + 1)..];
    if (folder.EndsWith('/')) folder = folder[..^1];
    return path == folder || path.StartsWith($"{folder}/", StringComparison.Ordinal);
  });

  [GeneratedRegex(@"(?:/|%2f|\\|%5c)(?:%2e|\.){1,2}(?:[/\\;]|%2f|%5c|$)", RegexOptions.IgnoreCase)]
  private static partial Regex DotSegment();

  public static string Missing(string kind, string value) => $"The core needs the grant \"{kind} {value}\": add it to the grants its entry file exports";
}
