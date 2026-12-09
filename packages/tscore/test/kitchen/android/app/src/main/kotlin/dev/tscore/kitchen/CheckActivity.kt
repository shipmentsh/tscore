package dev.tscore.kitchen

import android.app.Activity
import android.os.Bundle
import android.util.Log
import sh.shipment.tscore.CoreError
import sh.shipment.tscore.Handlers
import java.io.File
import java.security.KeyFactory
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

/** The kitchen core under the Kotlin host: test/native.ts android installs this, starts it and reads its log. */
class CheckActivity : Activity() {
  private val scope = MainScope()

  private class FakeDevice : Device {
    override suspend fun unlock(reason: String): Boolean {
      delay(if (reason == "slow") 300 else 10)
      return true
    }

    override fun vibrate(ms: Double) = say("vibrate $ms")

    override fun places(): Flow<Place> = flowOf(Place(1.0, 2.0), Place(3.0, 4.0))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val storage = File(filesDir, "check")
    val again = intent.getBooleanExtra("again", false)
    if (!again) storage.deleteRecursively()
    val core = KitchenCore(this, FakeDevice(), Handlers(this, storage = storage))
    say("kept at start: ${core.notes.value.size}")
    if (again) {
      scope.launch { core.open("kitchen") }
      return say("done")
    }
    scope.launch {
      try {
        core.open("kitchen")
        check(core)
        say("done")
      } catch (error: Throwable) {
        say("FAILED: $error")
      }
    }
  }

  private suspend fun check(core: KitchenCore) {
    val note = core.addNote("Milk")
    until("addNote returns and count follows") { note.title == "Milk" && core.count.value == 1.0 }
    until("pending is back to false") { !core.addNote.pending.value }

    val screen = core.notesScreen(Filter.All)
    until("a model opens and gets its values") { screen.view.value != null && screen.chosen.value == Filter.All }
    screen.text.value = "zzz"
    until("an input changes at once and derived values follow") { screen.text.value == "zzz" && screen.canClear.value && screen.view.value == ListView.Empty(true) }
    for (letter in "abcdef") screen.text.value += letter
    until("fast typing isn't overwritten by echoes") { screen.text.value == "zzzabcdef" }
    val cleared = scope.async { screen.cleared.first() }
    delay(20)
    screen.clear()
    until("a model action runs and its event arrives") { screen.text.value == "" }
    say("cleared: ${cleared.await()}")
    screen.text.value = "Mi"
    until("a list view") { (screen.view.value as? ListView.List)?.rows?.size == 1 }
    screen.close()

    val slow = scope.async { core.unlock("slow") }
    delay(50)
    val fast = core.unlock("fast")
    try {
      slow.await()
      error("the older latest call should fail")
    } catch (error: CoreError) {
      say("ok: older latest call failed as ${error.code}; newer answered $fast; failure stays ${core.unlock.failure.value}")
    }

    core.watchPlaces()
    delay(100)
    val place = core.where()
    check(place == Place(3.0, 4.0)) { "place $place" }
    say("ok: stream's last place $place")
    for (url in listOf("https://example.com/api/../admin", "https://example.com/api/%2E%2E/admin", "https://example.com/apix")) check(core.reach(url) == "refused") { "$url wasn't refused" }
    say("ok: grants refuse URLs outside them")
    val cached = core.cached()
    check(cached == "1 1 2 retried 7 collected") { "TanStack Query answered $cached" }
    say("ok: TanStack Query caches, invalidates, retries, observes and collects")
    val stored = core.storage()
    check(stored == """a b,theme/dark,é% | {"a b":"2","missing":null} | null | 0 | 0.1.254.255 2 4 | 255.216.0.128 | hello again | a,note.txt | null | note.txt | 0 | refused""") { "storage answered $stored" }
    say("ok: kv keys, blobs and files")
    val crypto = core.cryptography()
    // Android 14 has no Ed25519 keys, and later ones do: the host says so as the web would.
    val ed25519 = if (listOf("Ed25519", "EdDSA").any { runCatching { KeyFactory.getInstance(it) }.isSuccess }) "ok true true ok" else "NotSupportedError: This Android has no Ed25519 keys"
    check(crypto == "sha ok ok ok ok | hmac ok true false 128 | gcm ok hello OperationError | pbkdf2 ok | hkdf ok AES-GCM | ecdsa true true false true ok ok | ecdh ok ok true | ed25519 $ed25519 | x25519 ok | rsa ok true true true | jose ok true true") { "crypto.subtle answered $crypto" }
    say("ok: crypto.subtle matches the known answers")
    val platform = core.platform()
    check(platform == "android told") { "platform answered $platform" }
    say("ok: the core heard the platform, locale and time zone")

    core.runBackground("sync", 2.seconds)
    until("a background task ran") { core.notes.value.lastOrNull()?.title == "from the background" }
    until("the core heard the network") { core.online.value }

    val preview = NotesScreenModel.preview()
    until("a preview shows its samples") { preview.text.value == "Mi" && (preview.view.value as? ListView.List)?.rows?.firstOrNull()?.title == "Milk" }
    try {
      preview.clear()
      error("a preview's action should do nothing")
    } catch (error: CoreError) {
      say("ok: a preview's action fails as ${error.code} and shows no failure: ${preview.clear.failure.value == null}")
    }
    val corePreview = KitchenCore.preview(online = true)
    until("a core preview takes values and samples") { corePreview.online.value && corePreview.notes.value.firstOrNull()?.title == "Milk" }
  }

  private suspend fun until(what: String, ok: () -> Boolean) {
    repeat(300) {
      if (ok()) return say("ok: $what")
      delay(10)
    }
    error(what)
  }

  private companion object {
    fun say(text: String) {
      Log.i("kitchen-check", text)
    }
  }
}
