namespace TSCore;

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
