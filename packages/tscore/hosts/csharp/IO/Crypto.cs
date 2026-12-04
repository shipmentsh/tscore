using System.Buffers.Text;
using System.Security.Cryptography;

namespace TSCore;

internal sealed partial class IO
{
  /// <summary>crypto.*, with .NET's own crypto, off the core's thread: RSA keys and PBKDF2 take a while.</summary>
  private void Crypto(long id, Outgoing message) => Task.Run(() =>
  {
    try
    {
      Answer(id, true, Cryptography(message));
    }
    catch (PlatformNotSupportedException error)
    {
      Refuse(id, "unsupported", error.Message);
    }
    catch (Exception error)
    {
      Refuse(id, "failed", error.Message);
    }
  });

  private static string Cryptography(Outgoing message) => message.Op switch
  {
    "crypto.digest" => Based(CryptographicOperations.HashData(Hash(message.Hash), Bytes(message.Data))),
    "crypto.hmac" => Based(CryptographicOperations.HmacData(Hash(message.Hash), Url(message.Key?.K), Bytes(message.Data))),
    "crypto.encrypt" => Based(Seal(message)),
    "crypto.decrypt" => Based(Unseal(message)),
    "crypto.pbkdf2" => Based(Rfc2898DeriveBytes.Pbkdf2(Url(message.Key?.K), Bytes(message.Salt), message.Iterations ?? 0, Hash(message.Hash), (message.Length ?? 0) / 8)),
    "crypto.generate" => Json(Generate(message)),
    "crypto.sign" => Based(Sign(message)),
    "crypto.verify" => Verify(message) ? "true" : "false",
    _ => Based(Derive(message)),
  };

  private static byte[] Seal(Outgoing message)
  {
    using var aes = Gcm(message);
    var plain = Bytes(message.Data);
    var output = new byte[plain.Length + 16];
    aes.Encrypt(Bytes(message.Iv), plain, output.AsSpan(0, plain.Length), output.AsSpan(plain.Length), Bytes(message.AdditionalData));
    return output;
  }

  private static byte[] Unseal(Outgoing message)
  {
    using var aes = Gcm(message);
    var data = Bytes(message.Data);
    if (data.Length < 16) throw new CryptographicException("The data is shorter than its tag");
    var plain = new byte[data.Length - 16];
    aes.Decrypt(Bytes(message.Iv), data.AsSpan(0, plain.Length), data.AsSpan(plain.Length), plain, Bytes(message.AdditionalData));
    return plain;
  }

  private static AesGcm Gcm(Outgoing message)
  {
    if (Bytes(message.Iv).Length != 12) throw new PlatformNotSupportedException("This host's AES-GCM takes only a 12-byte iv");
    return new AesGcm(Url(message.Key?.K), 16);
  }

  private static Jwk Generate(Outgoing message)
  {
    switch (message.Name)
    {
      case "ECDSA":
        using (var key = ECDsa.Create(Curve(message.NamedCurve))) return Ec(key.ExportParameters(true), message.NamedCurve);
      case "ECDH":
        using (var key = ECDiffieHellman.Create(Curve(message.NamedCurve))) return Ec(key.ExportParameters(true), message.NamedCurve);
      case "X25519":
        using (var key = ECDiffieHellman.Create(X25519Curve()))
        {
          var made = key.ExportParameters(true);
          return new Jwk(Kty: "OKP", Crv: "X25519", X: Base64Url.EncodeToString(made.Q.X), D: Base64Url.EncodeToString(made.D));
        }
      case "RSASSA-PKCS1-v1_5" or "RSA-PSS":
        if (message.PublicExponent is { } exponent && Convert.ToHexString(Bytes(exponent)).TrimStart('0') != "10001")
          throw new PlatformNotSupportedException("This host makes RSA keys only with the exponent 65537");
        using (var key = RSA.Create(message.ModulusLength ?? 0))
        {
          var made = key.ExportParameters(true);
          return new Jwk(Kty: "RSA", N: UInt(made.Modulus), E: UInt(made.Exponent), D: UInt(made.D), P: UInt(made.P), Q: UInt(made.Q), Dp: UInt(made.DP), Dq: UInt(made.DQ), Qi: UInt(made.InverseQ));
        }
      default:
        throw Unsupported(message.Name);
    }
  }

  private static byte[] Sign(Outgoing message)
  {
    var key = message.Key ?? new Jwk();
    var data = Bytes(message.Data);
    switch (message.Name)
    {
      case "ECDSA":
        using (var ecdsa = ECDsa.Create(EcParameters(key))) return ecdsa.SignData(data, Hash(message.Hash));
      case "RSASSA-PKCS1-v1_5" or "RSA-PSS":
        using (var rsa = RSA.Create(RsaParameters(key))) return rsa.SignData(data, Hash(message.Hash), Padding(message));
      default:
        throw Unsupported(message.Name);
    }
  }

  /// <summary>A signature that doesn't parse is false; an algorithm the host lacks still fails.</summary>
  private static bool Verify(Outgoing message)
  {
    var key = message.Key ?? new Jwk();
    var (data, signature) = (Bytes(message.Data), Bytes(message.Signature));
    switch (message.Name)
    {
      case "ECDSA":
        using (var ecdsa = ECDsa.Create(EcParameters(key))) return Checked(() => ecdsa.VerifyData(data, signature, Hash(message.Hash)));
      case "RSASSA-PKCS1-v1_5" or "RSA-PSS":
        var padding = Padding(message);
        using (var rsa = RSA.Create(RsaParameters(key))) return Checked(() => rsa.VerifyData(data, signature, Hash(message.Hash), padding));
      default:
        throw Unsupported(message.Name);
    }
  }

  private static bool Checked(Func<bool> verify)
  {
    try
    {
      return verify();
    }
    catch (CryptographicException)
    {
      return false;
    }
  }

  private static byte[] Derive(Outgoing message)
  {
    var (key, other) = (message.Key ?? new Jwk(), message.Public ?? new Jwk());
    if (message.Name == "X25519")
    {
      using var own = ECDiffieHellman.Create(X25519Parameters(key));
      using var theirs = ECDiffieHellman.Create(X25519Parameters(other));
      return own.DeriveRawSecretAgreement(theirs.PublicKey);
    }
    if (message.Name != "ECDH") throw Unsupported(message.Name);
    using (var own = ECDiffieHellman.Create(EcParameters(key)))
    using (var theirs = ECDiffieHellman.Create(EcParameters(other)))
      return own.DeriveRawSecretAgreement(theirs.PublicKey);
  }

  private static HashAlgorithmName Hash(string? name) => name switch
  {
    "SHA-1" => HashAlgorithmName.SHA1,
    "SHA-256" => HashAlgorithmName.SHA256,
    "SHA-384" => HashAlgorithmName.SHA384,
    "SHA-512" => HashAlgorithmName.SHA512,
    _ => throw Unsupported(name),
  };

  /// <summary>.NET's PSS salt is as long as the hash, which is what the web uses most.</summary>
  private static RSASignaturePadding Padding(Outgoing message)
  {
    if (message.Name != "RSA-PSS") return RSASignaturePadding.Pkcs1;
    if (message.SaltLength is { } salt && salt != CryptographicOperations.HashData(Hash(message.Hash), []).Length)
      throw new PlatformNotSupportedException("This host's RSA-PSS takes only a salt as long as the hash");
    return RSASignaturePadding.Pss;
  }

  private static ECCurve Curve(string? name) => name switch
  {
    "P-256" => ECCurve.NamedCurves.nistP256,
    "P-384" => ECCurve.NamedCurves.nistP384,
    "P-521" => ECCurve.NamedCurves.nistP521,
    _ => throw Unsupported(name),
  };

  /// <summary>A private key without x and y gets its public key from .NET.</summary>
  private static ECParameters EcParameters(Jwk key) => new()
  {
    Curve = Curve(key.Crv),
    Q = key.X is null || key.Y is null ? default : new ECPoint { X = Url(key.X), Y = Url(key.Y) },
    D = key.D is null ? null : Url(key.D),
  };

  private static Jwk Ec(ECParameters made, string? curve) =>
    new(Kty: "EC", Crv: curve, X: Base64Url.EncodeToString(made.Q.X), Y: Base64Url.EncodeToString(made.Q.Y), D: Base64Url.EncodeToString(made.D));

  /// <summary>.NET wants d as long as n, and the CRT values half as long.</summary>
  private static RSAParameters RsaParameters(Jwk key)
  {
    var modulus = Url(key.N);
    var half = (modulus.Length + 1) / 2;
    byte[]? Sized(string? value, int length) => value is null ? null : Padded(Url(value), length);
    return new RSAParameters
    {
      Modulus = modulus,
      Exponent = Url(key.E),
      D = Sized(key.D, modulus.Length),
      P = Sized(key.P, half),
      Q = Sized(key.Q, half),
      DP = Sized(key.Dp, half),
      DQ = Sized(key.Dq, half),
      InverseQ = Sized(key.Qi, half),
    };
  }

  private static byte[] Padded(byte[] value, int length) =>
    value.Length >= length ? value : [.. new byte[length - value.Length], .. value];

  /// <summary>A JWK integer, without .NET's leading zeros.</summary>
  private static string? UInt(byte[]? value)
  {
    if (value is null) return null;
    var start = value.AsSpan().IndexOfAnyExcept((byte)0);
    return Base64Url.EncodeToString(value.AsSpan(start < 0 ? value.Length - 1 : start));
  }

  /// <summary>X25519 where .NET's ECDH takes curve25519, which is Windows; checked once against RFC 7748.</summary>
  private static ECCurve X25519Curve() => x25519Works.Value ? ECCurve.CreateFromFriendlyName("curve25519") : throw Unsupported("X25519");

  private static ECParameters X25519Parameters(Jwk key) => new()
  {
    Curve = X25519Curve(),
    Q = key.X is null ? default : new ECPoint { X = Url(key.X), Y = new byte[32] },
    D = key.D is null ? null : Url(key.D),
  };

  private static readonly Lazy<bool> x25519Works = new(() =>
  {
    if (!OperatingSystem.IsWindows()) return false;
    try
    {
      var curve = ECCurve.CreateFromFriendlyName("curve25519");
      using var own = ECDiffieHellman.Create(new ECParameters { Curve = curve, D = Convert.FromHexString("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a") });
      using var theirs = ECDiffieHellman.Create(new ECParameters { Curve = curve, Q = new ECPoint { X = Convert.FromHexString("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"), Y = new byte[32] } });
      return Convert.ToHexString(own.DeriveRawSecretAgreement(theirs.PublicKey)) == "4A5D9D5BA4CE2DE1728E3BF480350F25E07E21C947D19E3376F09B3C1E161742";
    }
    catch (Exception)
    {
      return false;
    }
  });

  private static PlatformNotSupportedException Unsupported(string? name) => new($"This host has no {name}");

  private static byte[] Bytes(string? text) => Convert.FromBase64String(text ?? "");

  private static byte[] Url(string? text) => Base64Url.DecodeFromChars(text ?? "");

  private static string Based(byte[] bytes) => Json(Convert.ToBase64String(bytes));
}
