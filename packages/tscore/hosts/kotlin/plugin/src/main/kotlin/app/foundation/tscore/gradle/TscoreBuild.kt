package app.foundation.tscore.gradle

import java.io.File
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations

/** Builds the TypeScript core with tscore for one variant: its Kotlin API and its native library. */
abstract class TscoreBuild : DefaultTask() {
  @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val sources: ConfigurableFileCollection
  @get:Input abstract val release: Property<Boolean>
  @get:Input abstract val packageName: Property<String>
  @get:Internal abstract val root: DirectoryProperty
  @get:OutputDirectory abstract val kotlin: DirectoryProperty
  @get:OutputDirectory abstract val jni: DirectoryProperty
  @get:Inject abstract val exec: ExecOperations

  @TaskAction
  fun build() {
    exec.exec {
      workingDir = root.get().asFile
      environment("PATH", listOf("/opt/homebrew/bin", "/usr/local/bin", "${System.getProperty("user.home")}/.volta/bin", "${System.getProperty("user.home")}/.local/share/fnm/aliases/default/bin", "${System.getProperty("user.home")}/.local/share/mise/shims", System.getenv("PATH")).filterNotNull().joinToString(File.pathSeparator))
      commandLine(listOf("node", "node_modules/tscore/dist/index.mjs", "build", "--target", "android", "--kotlin", kotlin.get().asFile.path, "--package", packageName.get(), "--jni", jni.get().asFile.path) + if (release.get()) listOf("--release") else emptyList())
    }
  }
}
