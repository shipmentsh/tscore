plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
  id("org.jetbrains.kotlin.plugin.serialization")
  id("app.foundation.tscore")
}

android {
  namespace = "dev.tscore.hello"
  compileSdk = 37
  compileSdkMinor = 2
  defaultConfig {
    applicationId = "dev.tscore.hello"
    minSdk = 26
    targetSdk = 37
    versionCode = 1
    versionName = "1.0"
    ndk { abiFilters += "arm64-v8a" }
  }
  buildFeatures { compose = true }
}

dependencies {
  implementation(platform("androidx.compose:compose-bom:2026.11.01"))
  implementation("androidx.compose.material3:material3")
  implementation("androidx.compose.ui:ui-tooling-preview")
  debugImplementation("androidx.compose.ui:ui-tooling")
  implementation("androidx.activity:activity-compose:1.13.0")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
}
