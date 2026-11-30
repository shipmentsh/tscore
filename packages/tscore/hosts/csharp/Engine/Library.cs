using System.Reflection;
using System.Runtime.InteropServices;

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
