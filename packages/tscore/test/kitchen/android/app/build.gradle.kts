plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.serialization")
  id("app.foundation.tscore")
}

android {
  namespace = "dev.tscore.kitchen"
  compileSdk = 37
  compileSdkMinor = 2
  defaultConfig {
    applicationId = "dev.tscore.kitchen"
    minSdk = 26
    targetSdk = 37
    versionCode = 1
    versionName = "1.0"
    ndk { abiFilters += "arm64-v8a" }
  }
}
