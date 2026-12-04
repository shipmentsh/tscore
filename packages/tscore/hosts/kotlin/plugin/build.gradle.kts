plugins {
  `kotlin-dsl`
}

dependencies {
  compileOnly("com.android.tools.build:gradle-api:9.5.3")
  compileOnly("com.android.tools.build:builder:9.5.3")
  compileOnly("org.ow2.asm:asm-commons:9.11.1")
}

/** The host the plugin adds from Maven has the npm package's version. */
val written = tasks.register("tscoreVersion") {
  val version = (groovy.json.JsonSlurper().parse(file("../../../package.json")) as Map<*, *>)["version"] as String
  val folder = layout.buildDirectory.dir("version")
  inputs.property("version", version)
  outputs.dir(folder)
  doLast { folder.get().file("tscore-version").asFile.writeText(version) }
}
sourceSets.main { resources.srcDir(written) }

gradlePlugin {
  plugins {
    register("tscore") {
      id = "sh.shipment.tscore"
      implementationClass = "sh.shipment.tscore.gradle.TscorePlugin"
    }
  }
}
