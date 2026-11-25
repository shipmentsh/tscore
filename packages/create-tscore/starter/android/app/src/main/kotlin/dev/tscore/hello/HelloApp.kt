package dev.tscore.hello

import android.app.Application

class HelloApp : Application() {
  val core by lazy { HelloCore(this) }
}
