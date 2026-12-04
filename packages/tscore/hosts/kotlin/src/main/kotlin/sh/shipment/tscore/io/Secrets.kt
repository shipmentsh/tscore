package sh.shipment.tscore

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

private const val CIPHER = "AES/GCM/NoPadding"

/** One at a time and in order, off the core's thread: the Keystore is slow. */
private val secretWork = Dispatchers.IO.limitedParallelism(1)

/** Secrets, encrypted with a key the Android Keystore holds. */
internal fun IO.secret(id: Int, message: Outgoing) {
  val name = message.name ?: ""
  if (!grants.allows("secret.keep", name)) return refuse(id, "refused", grants.missing("secret.keep", name))
  val file = named("secrets", name)
  engine.scope.launch(secretWork) {
    try {
      answer(id, true, secretAnswer(file, name, message))
    } catch (error: Exception) {
      refuse(id, "error", error.message ?: error.toString())
    }
  }
}

private fun IO.secretAnswer(file: java.io.File, name: String, message: Outgoing): String = when (message.op) {
  "secret.get" -> {
    val text = if (file.exists()) unstored(file.name, file.readBytes())?.second?.decodeToString() else null
    if (text == null) {
      "null"
    } else {
      val sealed = Base64.decode(text, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(128, sealed, 0, 12)) }
      Engine.encode(cipher.doFinal(sealed, 12, sealed.size - 12).decodeToString())
    }
  }
  "secret.set" -> {
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, secretKey) }
    val sealed = Base64.encodeToString(cipher.iv + cipher.doFinal((message.value ?: "").encodeToByteArray()), Base64.NO_WRAP)
    file.writeAtomically(stored(name, sealed.encodeToByteArray()))
    "null"
  }
  else -> {
    file.delete()
    "null"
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
