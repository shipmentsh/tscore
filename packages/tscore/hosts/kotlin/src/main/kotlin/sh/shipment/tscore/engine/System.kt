package sh.shipment.tscore

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap

/** Everything the device says, for a core that's starting. */
internal fun Engine.news() = SystemMessage(-1, active, online, "android", appVersion(), Locale.getDefault().toLanguageTag(), TimeZone.getDefault().id)

private fun Engine.appVersion(): String {
  val context = handlers.context
  val info = if (Build.VERSION.SDK_INT >= 33) context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
    else @Suppress("DEPRECATION") context.packageManager.getPackageInfo(context.packageName, 0)
  return info.versionName ?: ""
}

/**
 * Tells the core when the app goes to the background and comes back, when the network goes and comes back, and when
 * the person changes the locale or time zone. Kept values are saved on the way out, as the app may not come back.
 */
internal fun Engine.watchSystem() {
  val lifecycle = ProcessLifecycleOwner.get().lifecycle
  // Started for a background task, with no screen yet: onStart and onStop don't come, so the core hears it here.
  if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) tell(SystemMessage(-1, active = false))
  lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStart(owner: LifecycleOwner) = tell(SystemMessage(-1, active = true))

    override fun onStop(owner: LifecycleOwner) {
      keeper.flush()
      tell(SystemMessage(-1, active = false))
    }
  })
  val changes = IntentFilter(Intent.ACTION_LOCALE_CHANGED).apply { addAction(Intent.ACTION_TIMEZONE_CHANGED) }
  val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = tell(SystemMessage(-1, locale = Locale.getDefault().toLanguageTag(), timeZone = TimeZone.getDefault().id))
  }
  // Only the system sends these, which a receiver that isn't exported still gets.
  if (Build.VERSION.SDK_INT >= 33) handlers.context.registerReceiver(receiver, changes, Context.RECEIVER_NOT_EXPORTED)
  else handlers.context.registerReceiver(receiver, changes)
  val connectivity = handlers.context.getSystemService(ConnectivityManager::class.java) ?: return
  // The callback says nothing while there's no network, so a launch without one is told here.
  if (connectivity.activeNetwork == null) tell(SystemMessage(-1, online = false))
  val networks = ConcurrentHashMap.newKeySet<Network>()
  connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      networks.add(network)
      tell(SystemMessage(-1, online = true))
    }

    override fun onLost(network: Network) {
      networks.remove(network)
      if (networks.isEmpty()) tell(SystemMessage(-1, online = false))
    }
  })
}

private fun Engine.tell(news: SystemMessage) = synchronized(gate) {
  news.active?.let { active = it }
  news.online?.let { online = it }
  post(wire.encodeToString(news))
}
