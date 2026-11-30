package app.foundation.tscore

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val CIPHER = "AES/GCM/NoPadding"

/** Secrets, encrypted with a key the Android Keystore holds. */
internal fun IO.secret(id: Int, message: Outgoing) {
  val name = message.name ?: ""
  if (!grants.allows("secret.keep", name)) return refuse(id, "refused", grants.missing("secret.keep", name))
  val file = named("secrets", name)
  try {
    when (message.op) {
      "secret.get" -> {
        if (!file.exists()) return answer(id, true, "null")
        val sealed = Base64.decode(file.readText(), Base64.NO_WRAP)
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(128, sealed, 0, 12)) }
        answer(id, true, Engine.encode(cipher.doFinal(sealed, 12, sealed.size - 12).decodeToString()))
      }
      "secret.set" -> {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, secretKey) }
        file.writeAtomically(Base64.encodeToString(cipher.iv + cipher.doFinal((message.value ?: "").encodeToByteArray()), Base64.NO_WRAP))
        answer(id, true, "null")
      }
      else -> {
        file.delete()
        answer(id, true, "null")
      }
    }
  } catch (error: Exception) {
    refuse(id, "error", error.message ?: error.toString())
  }
}

internal fun IO.loadSecretKey(): SecretKey {
  val alias = "tscore.${engine.name}"
  val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  (store.getKey(alias, null) as SecretKey?)?.let { return it }
  val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
    .setKeySize(256)
    .build()
  return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
}
