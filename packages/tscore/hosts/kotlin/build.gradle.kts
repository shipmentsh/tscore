plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.plugin.serialization")
  `maven-publish`
}

android {
  namespace = "sh.shipment.tscore"
  compileSdk = 37
  defaultConfig {
    minSdk = 26
    consumerProguardFiles("consumer-rules.pro")
  }
  publishing {
    singleVariant("release") { withSourcesJar() }
  }
}

dependencies {
  api("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
  api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
  api("com.squareup.okhttp3:okhttp:5.5.1")
  compileOnly("androidx.compose.runtime:runtime:1.13.1")
  implementation("androidx.sqlite:sqlite-bundled:2.7.1")
  implementation("androidx.lifecycle:lifecycle-process:2.11.1")
}

/** The AAR for Maven, sh.shipment:tscore, at the npm package's version, for apps that don't take the host from node_modules. */
publishing {
  publications {
    register<MavenPublication>("release") {
      groupId = "sh.shipment"
      artifactId = "tscore"
      version = (groovy.json.JsonSlurper().parse(file("../../package.json")) as Map<*, *>)["version"] as String
      afterEvaluate { from(components["release"]) }
    }
  }
  repositories {
    maven {
      name = "build"
      url = uri(layout.buildDirectory.dir("repo"))
    }
  }
}
