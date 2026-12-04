#if WINDOWS
using Windows.Security.Credentials;
#endif

namespace TSCore;

internal sealed partial class IO
{
#if WINDOWS
  /// <summary>Secrets, in the Credential Locker.</summary>
  private void Secret(long id, Outgoing message)
  {
    var name = message.Name ?? "";
    if (!Grants.Allows("secret.keep", name)) { Refuse(id, "refused", Grants.Missing("secret.keep", name)); return; }
    var vault = new PasswordVault();
    var resource = $"{App.Id}/tscore/{engine.Name}";
    var found = Stored(vault, resource, name);
    if (message.Op == "secret.get")
    {
      Answer(id, true, found is null ? "null" : Json(found.Password));
      return;
    }
    if (found is not null) vault.Remove(found);
    if (message.Op == "secret.set") vault.Add(new PasswordCredential(resource, name, message.Value ?? ""));
    Answer(id, true, "null");
  }

  /// <summary>The stored credential with its password, or null when there's none.</summary>
  private static PasswordCredential? Stored(PasswordVault vault, string resource, string name)
  {
    try
    {
      return vault.Retrieve(resource, name);
    }
    catch (Exception error) when (error.HResult == unchecked((int)0x80070490))
    {
      return null;
    }
  }
#else
  private void Secret(long id, Outgoing message) => Refuse(id, "refused", "This host keeps secrets only on Windows");
#endif
}
