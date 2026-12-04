package sh.shipment.tscore

import android.content.Context
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

/** What the app can hand the core's I/O, such as its own OkHttpClient for proxies, pinning or logging. */
class Handlers private constructor(
  val client: OkHttpClient,
  /** Where `app:/` paths and key-value files live. Defaults to the app's no-backup files, since secrets can't be restored on another device anyway. */
  val storage: File,
  private val appContext: Context?,
) {
  constructor(context: Context, client: OkHttpClient = sharedClient, storage: File = context.noBackupFilesDir) : this(client, storage, context.applicationContext)

  /** The application's context, for the network and lifecycle. */
  val context: Context get() = appContext ?: error("a preview has no context")

  internal companion object {
    /** A minute to read, as URLSession waits on Apple platforms. */
    val sharedClient by lazy { OkHttpClient.Builder().readTimeout(60, TimeUnit.SECONDS).build() }
    val preview by lazy { Handlers(sharedClient, File("preview"), null) }
  }
}
