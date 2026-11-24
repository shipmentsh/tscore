pluginManagement {
  includeBuild("../node_modules/tscore/hosts/kotlin/plugin")
  repositories {
    google()
    mavenCentral()
    gradlePluginPortal()
  }
  plugins {
    id("com.android.application") version "9.5.2"
    id("com.android.library") version "9.5.2"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21"
    id("org.jetbrains.kotlin.plugin.serialization") version "2.4.21"
  }
}

dependencyResolutionManagement {
  repositories {
    google()
    mavenCentral()
  }
}

rootProject.name = "kitchen"
include(":app", ":tscore")
project(":tscore").projectDir = file("../node_modules/tscore/hosts/kotlin")
