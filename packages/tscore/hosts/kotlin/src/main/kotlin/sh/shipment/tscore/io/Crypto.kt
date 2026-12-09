package sh.shipment.tscore

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.Key
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.NoSuchAlgorithmException
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.SignatureException
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPrivateCrtKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.PSSParameterSpec
import java.security.spec.RSAKeyGenParameterSpec
import java.security.spec.RSAPrivateCrtKeySpec
import java.security.spec.RSAPrivateKeySpec
import java.security.spec.RSAPublicKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** crypto.subtle's requests, answered with java.security and javax.crypto, off the core's thread. X25519 needs Android 13, and Ed25519 a later one: Android 14 has none. */
internal fun IO.crypto(id: Int, message: Outgoing) {
  engine.scope.launch(Dispatchers.Default) {
    try {
      answer(id, true, Cryptography(message).run())
    } catch (error: CoreError) {
      refuse(id, error.code, error.message)
    } catch (error: NoSuchAlgorithmException) {
      refuse(id, "unsupported", error.message ?: "This Android has no such algorithm")
    } catch (error: Exception) {
      refuse(id, "failed", error.message ?: error.toString())
    }
  }
}

private fun failed(message: String) = CoreError("failed", message)

private fun unsupported(message: String) = CoreError("unsupported", message)

private class Cryptography(val message: Outgoing) {
  val name = message.name ?: ""
  val key = message.key ?: Jwk()

  /** The answer's value, as JSON text. */
  fun run(): String = when (message.op) {
    "crypto.digest" -> based(MessageDigest.getInstance(hash()).digest(bytes(message.data)))
    "crypto.hmac" -> based(hmac(member(key.k, "k")).doFinal(bytes(message.data)))
    "crypto.encrypt", "crypto.decrypt" -> based(gcm())
    "crypto.pbkdf2" -> based(pbkdf2())
    "crypto.generate" -> wire.encodeToString(Jwk.serializer(), generate())
    "crypto.sign" -> based(sign())
    "crypto.verify" -> if (verify()) "true" else "false"
    "crypto.derive" -> based(derive())
    else -> throw CoreError("invalid", "The host has no handler for ${message.op}")
  }

  // Hashes

  fun hash() = when (message.hash) {
    "SHA-1", "SHA-256", "SHA-384", "SHA-512" -> message.hash
    else -> throw unsupported("${message.hash} isn't a hash")
  }

  /** The hash as java.security names it in Hmac and Signature algorithms: SHA256. */
  fun short() = hash().replace("-", "")

  fun hashLength() = MessageDigest.getInstance(hash()).digestLength

  fun hmac(secret: ByteArray) = Mac.getInstance("Hmac${short()}").apply { init(RawKey(secret, "Hmac${short()}")) }

  // AES-GCM

  fun gcm(): ByteArray {
    val decrypt = message.op == "crypto.decrypt"
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(if (decrypt) Cipher.DECRYPT_MODE else Cipher.ENCRYPT_MODE, SecretKeySpec(member(key.k, "k"), "AES"), GCMParameterSpec(128, bytes(message.iv)))
    message.additionalData?.let { cipher.updateAAD(bytes(it)) }
    return try {
      cipher.doFinal(bytes(message.data))
    } catch (_: AEADBadTagException) {
      throw failed("The data doesn't match its tag")
    }
  }

  // PBKDF2, over the password's bytes as they are: PBEKeySpec would take characters.

  fun pbkdf2(): ByteArray {
    val iterations = message.iterations ?: 0
    if (iterations < 1) throw failed("PBKDF2 needs at least one iteration")
    val mac = hmac(member(key.k, "k"))
    val salt = bytes(message.salt)
    val out = ByteArray((message.length ?: 0) / 8)
    var block = 1
    var at = 0
    while (at < out.size) {
      mac.update(salt)
      var u = mac.doFinal(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
      val t = u.copyOf()
      repeat(iterations - 1) {
        u = mac.doFinal(u)
        for (i in t.indices) t[i] = (t[i].toInt() xor u[i].toInt()).toByte()
      }
      t.copyInto(out, at, 0, minOf(t.size, out.size - at))
      at += t.size
      block++
    }
    return out
  }

  // Keys

  fun generate(): Jwk = when (name) {
    "ECDSA", "ECDH" -> {
      val curve = curveName(message.namedCurve)
      val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec(curve)) }.generateKeyPair()
      val public = pair.public as ECPublicKey
      val size = fieldSize(public.params)
      Jwk(
        kty = "EC",
        crv = message.namedCurve,
        x = url(fixed(public.w.affineX, size)),
        y = url(fixed(public.w.affineY, size)),
        d = url(fixed((pair.private as ECPrivateKey).s, size)),
      )
    }
    "Ed25519", "X25519" -> {
      val pair = KeyPairGenerator.getInstance(name).generateKeyPair()
      Jwk(kty = "OKP", crv = name, x = url(pair.public.encoded.takeLast(32).toByteArray()), d = url(seed(pair.private.encoded)))
    }
    "RSASSA-PKCS1-v1_5", "RSA-PSS" -> {
      val exponent = BigInteger(1, bytes(message.publicExponent))
      val generator = KeyPairGenerator.getInstance("RSA").apply { initialize(RSAKeyGenParameterSpec(message.modulusLength ?: 0, exponent)) }
      val private = generator.generateKeyPair().private as RSAPrivateCrtKey
      Jwk(
        kty = "RSA",
        n = url(unsigned(private.modulus)),
        e = url(unsigned(private.publicExponent)),
        d = url(unsigned(private.privateExponent)),
        p = url(unsigned(private.primeP)),
        q = url(unsigned(private.primeQ)),
        dp = url(unsigned(private.primeExponentP)),
        dq = url(unsigned(private.primeExponentQ)),
        qi = url(unsigned(private.crtCoefficient)),
      )
    }
    else -> throw unsupported("$name keys aren't generated here")
  }

  fun curveName(crv: String?) = when (crv) {
    "P-256" -> "secp256r1"
    "P-384" -> "secp384r1"
    "P-521" -> "secp521r1"
    else -> throw unsupported("The curve $crv isn't supported")
  }

  fun curve(crv: String?): ECParameterSpec =
    AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec(curveName(crv))) }.getParameterSpec(ECParameterSpec::class.java)

  fun fieldSize(params: ECParameterSpec) = (params.curve.field.fieldSize + 7) / 8

  fun ecPrivate(jwk: Jwk): PrivateKey =
    KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, member(jwk.d, "d")), curve(jwk.crv)))

  fun ecPublic(jwk: Jwk): PublicKey {
    val point = ECPoint(BigInteger(1, member(jwk.x, "x")), BigInteger(1, member(jwk.y, "y")))
    return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, curve(jwk.crv)))
  }

  fun rsaPrivate(): PrivateKey {
    fun number(value: String?, name: String) = BigInteger(1, member(value, name))
    val spec = if (key.p == null) {
      RSAPrivateKeySpec(number(key.n, "n"), number(key.d, "d"))
    } else {
      RSAPrivateCrtKeySpec(
        number(key.n, "n"), number(key.e, "e"), number(key.d, "d"), number(key.p, "p"),
        number(key.q, "q"), number(key.dp, "dp"), number(key.dq, "dq"), number(key.qi, "qi"),
      )
    }
    return KeyFactory.getInstance("RSA").generatePrivate(spec)
  }

  fun rsaPublic(): PublicKey =
    KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(BigInteger(1, member(key.n, "n")), BigInteger(1, member(key.e, "e"))))

  /** Ed25519 and X25519 keys, as PKCS#8 and X.509 wrap them: the OID is 1.3.101.112 or .110. */
  fun okpFactory(curve: String) = factory(if (curve == "Ed25519") listOf("Ed25519", "EdDSA") else listOf("X25519", "XDH"))

  fun okpOid(curve: String) = if (curve == "Ed25519") 0x70 else 0x6e

  fun okpPrivate(jwk: Jwk): PrivateKey {
    val prefix = hex("302e020100300506032b65${"%02x".format(okpOid(jwk.crv ?: name))}04220420")
    return okpFactory(jwk.crv ?: name).generatePrivate(PKCS8EncodedKeySpec(prefix + member(jwk.d, "d")))
  }

  fun okpPublic(jwk: Jwk): PublicKey {
    val prefix = hex("302a300506032b65${"%02x".format(okpOid(jwk.crv ?: name))}032100")
    return okpFactory(jwk.crv ?: name).generatePublic(X509EncodedKeySpec(prefix + member(jwk.x, "x")))
  }

  fun factory(names: List<String>): KeyFactory {
    for (each in names) {
      try {
        return KeyFactory.getInstance(each)
      } catch (_: NoSuchAlgorithmException) {
      }
    }
    throw unsupported("This Android has no ${names.first()} keys")
  }

  /** A PKCS#8 Ed25519 or X25519 key's 32-byte seed: the OCTET STRING inside the private key's OCTET STRING. */
  fun seed(pkcs8: ByteArray): ByteArray {
    for (i in 0..pkcs8.size - 36) {
      if (pkcs8[i] == 0x04.toByte() && pkcs8[i + 1] == 0x22.toByte() && pkcs8[i + 2] == 0x04.toByte() && pkcs8[i + 3] == 0x20.toByte()) {
        return pkcs8.copyOfRange(i + 4, i + 36)
      }
    }
    throw failed("The key came back in an unknown form")
  }

  // Signatures

  fun sign(): ByteArray {
    val data = bytes(message.data)
    return when (name) {
      "ECDSA" -> {
        val private = ecPrivate(key)
        val der = Signature.getInstance("${short()}withECDSA").apply { initSign(private); update(data) }.sign()
        toP1363(der, fieldSize(curve(key.crv)))
      }
      "Ed25519" -> Signature.getInstance("Ed25519").apply { initSign(okpPrivate(key)); update(data) }.sign()
      "RSASSA-PKCS1-v1_5", "RSA-PSS" -> rsaSignature().apply { initSign(rsaPrivate()); update(data) }.sign()
      else -> throw unsupported("$name doesn't sign here")
    }
  }

  fun verify(): Boolean {
    val data = bytes(message.data)
    val signature = bytes(message.signature)
    return try {
      when (name) {
        "ECDSA" -> {
          val size = fieldSize(curve(key.crv))
          if (signature.size != size * 2) return false
          Signature.getInstance("${short()}withECDSA").apply { initVerify(ecPublic(key)); update(data) }.verify(toDer(signature, size))
        }
        "Ed25519" -> Signature.getInstance("Ed25519").apply { initVerify(okpPublic(key)); update(data) }.verify(signature)
        "RSASSA-PKCS1-v1_5", "RSA-PSS" -> rsaSignature().apply { initVerify(rsaPublic()); update(data) }.verify(signature)
        else -> throw unsupported("$name doesn't verify here")
      }
    } catch (_: SignatureException) {
      false
    }
  }

  fun rsaSignature(): Signature {
    if (name != "RSA-PSS") return Signature.getInstance("${short()}withRSA")
    val spec = PSSParameterSpec(hash(), "MGF1", MGF1ParameterSpec(hash()), message.saltLength ?: hashLength(), 1)
    val signature = try {
      Signature.getInstance("${short()}withRSA/PSS")
    } catch (_: NoSuchAlgorithmException) {
      Signature.getInstance("RSASSA-PSS")
    }
    try {
      signature.setParameter(spec)
    } catch (error: GeneralSecurityException) {
      throw unsupported("RSA-PSS with a ${message.saltLength}-byte salt isn't supported here: ${error.message}")
    }
    return signature
  }

  // Agreement

  fun derive(): ByteArray {
    val other = message.other ?: throw failed("$name needs the other side's public key")
    val (agreement, own, theirs) = when (name) {
      "ECDH" -> Triple(KeyAgreement.getInstance("ECDH"), ecPrivate(key) as Key, ecPublic(other) as Key)
      "X25519" -> Triple(agreement(listOf("X25519", "XDH")), okpPrivate(key) as Key, okpPublic(other) as Key)
      else -> throw unsupported("$name doesn't derive here")
    }
    agreement.init(own)
    agreement.doPhase(theirs, true)
    return agreement.generateSecret()
  }

  fun agreement(names: List<String>): KeyAgreement {
    for (each in names) {
      try {
        return KeyAgreement.getInstance(each)
      } catch (_: NoSuchAlgorithmException) {
      }
    }
    throw unsupported("This Android has no ${names.first()} agreement")
  }

  // Bytes

  fun bytes(base64: String?): ByteArray = try {
    Base64.getDecoder().decode(base64 ?: "")
  } catch (_: IllegalArgumentException) {
    throw CoreError("invalid", "Bytes must be base64")
  }

  fun based(bytes: ByteArray) = Engine.encode(Base64.getEncoder().encodeToString(bytes))

  fun member(value: String?, name: String): ByteArray = try {
    Base64.getUrlDecoder().decode(value ?: throw failed("The key has no $name"))
  } catch (_: IllegalArgumentException) {
    throw failed("The key's $name isn't base64url")
  }

  fun url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  fun unsigned(value: BigInteger): ByteArray = value.toByteArray().let { if (it.size > 1 && it[0] == 0.toByte()) it.copyOfRange(1, it.size) else it }

  fun fixed(value: BigInteger, size: Int): ByteArray {
    val bytes = unsigned(value)
    return ByteArray(size - bytes.size) + bytes
  }

  fun hex(text: String) = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

  /** A DER ECDSA signature, SEQUENCE { INTEGER r, INTEGER s }, as r and s side by side. */
  fun toP1363(der: ByteArray, size: Int): ByteArray {
    var at = 2
    if (der[1].toInt() and 0x80 != 0) at += der[1].toInt() and 0x7f
    fun integer(): ByteArray {
      if (der[at] != 0x02.toByte()) throw failed("The signature came back in an unknown form")
      val length = der[at + 1].toInt() and 0xff
      val value = der.copyOfRange(at + 2, at + 2 + length)
      at += 2 + length
      return fixed(BigInteger(1, value), size)
    }
    return integer() + integer()
  }

  fun toDer(p1363: ByteArray, size: Int): ByteArray {
    fun integer(part: ByteArray): ByteArray {
      val value = BigInteger(1, part).toByteArray()
      return byteArrayOf(0x02, value.size.toByte()) + value
    }
    val body = integer(p1363.copyOfRange(0, size)) + integer(p1363.copyOfRange(size, size * 2))
    val length = if (body.size < 128) byteArrayOf(body.size.toByte()) else byteArrayOf(0x81.toByte(), body.size.toByte())
    return byteArrayOf(0x30) + length + body
  }
}

/** Raw key bytes, the empty ones too, which SecretKeySpec refuses. */
private class RawKey(private val bytes: ByteArray, private val algorithm: String) : SecretKey {
  override fun getAlgorithm() = algorithm

  override fun getFormat() = "RAW"

  override fun getEncoded() = bytes.copyOf()
}
