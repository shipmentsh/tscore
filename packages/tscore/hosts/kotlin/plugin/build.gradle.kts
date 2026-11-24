plugins {
  `kotlin-dsl`
}

dependencies {
  compileOnly("com.android.tools.build:gradle-api:9.5.2")
  compileOnly("com.android.tools.build:builder:9.5.2")
  compileOnly("org.ow2.asm:asm-commons:9.9")
}

gradlePlugin {
  plugins {
    register("tscore") {
      id = "app.foundation.tscore"
      implementationClass = "app.foundation.tscore.gradle.TscorePlugin"
    }
  }
}
