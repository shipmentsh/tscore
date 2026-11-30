package app.foundation.tscore

import android.net.ConnectivityManager
import android.net.Network
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.concurrent.ConcurrentHashMap

/** Tells the core when the app goes to the background and comes back, and when the network goes and comes back. Kept values are saved on the way out, as the app may not come back. */
internal fun Engine.watchSystem() {
  ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStart(owner: LifecycleOwner) = tell(active = true)

    override fun onStop(owner: LifecycleOwner) {
      keeper.flush()
      tell(active = false)
    }
  })
  val connectivity = handlers.context.getSystemService(ConnectivityManager::class.java) ?: return
  val networks = ConcurrentHashMap.newKeySet<Network>()
  connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      networks.add(network)
      tell(online = true)
    }

    override fun onLost(network: Network) {
      networks.remove(network)
      if (networks.isEmpty()) tell(online = false)
    }
  })
}

private fun Engine.tell(active: Boolean? = null, online: Boolean? = null) = synchronized(gate) {
  if (active != null) this.active = active
  if (online != null) this.online = online
  post(wire.encodeToString(SystemMessage(-1, active, online)))
}
