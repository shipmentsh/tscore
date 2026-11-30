package app.foundation.tscore.gradle

import java.io.File
import java.util.zip.ZipFile
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.Directory
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFile
import org.gradle.api.provider.ListProperty
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

/** Reads what the compilers made of a module's own source. */
abstract class CompiledTask : DefaultTask() {
  @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val jars: ListProperty<RegularFile>
  @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val folders: ListProperty<Directory>

  protected open fun compiled(): Map<String, ByteArray> = classesIn(folders.get().map { it.asFile } + jars.get().map { it.asFile })

  protected fun classesIn(all: Iterable<File>): Map<String, ByteArray> = buildMap {
    for (file in all) {
      if (file.isDirectory) putAll(classesIn(file))
      else if (file.exists()) ZipFile(file).use { zip ->
        for (entry in zip.entries()) if (entry.name.endsWith(".class")) put(entry.name.removeSuffix(".class"), zip.getInputStream(entry).readBytes())
      }
    }
  }

  protected fun classesIn(folder: File): Map<String, ByteArray> =
    folder.walk().filter { it.extension == "class" }.associate { it.relativeTo(folder).invariantSeparatorsPath.removeSuffix(".class") to it.readBytes() }

  protected fun keep(classes: Map<String, ByteArray>, folder: File) {
    for ((name, bytes) in classes) folder.resolve("$name.class").apply { parentFile.mkdirs() }.writeBytes(bytes)
  }
}

/** Gives a library's classes to the app's swaps. */
@DisableCachingByDefault
abstract class TscoreClasses : CompiledTask() {
  @get:OutputDirectory abstract val copied: DirectoryProperty

  @TaskAction
  fun copy() {
    val folder = copied.get().asFile
    folder.deleteRecursively()
    folder.mkdirs()
    keep(compiled(), folder)
  }
}

/** Reads the app's classes and its modules'. */
abstract class AppTask : CompiledTask() {
  /** The modules whose functions can be swapped, and those whose can't. */
  @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val modules: ConfigurableFileCollection
  @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val others: ConfigurableFileCollection
  /** The classes the app that's running was built from, and what its last swap made of them. */
  @get:Internal abstract val built: DirectoryProperty

  init {
    outputs.upToDateWhen { false }
  }

  override fun compiled() = super.compiled() + classesIn(modules)
}

/** Keeps the classes an app is built from, for tscore dev to swap what changes after. */
@DisableCachingByDefault
abstract class TscoreBuilt : AppTask() {
  @TaskAction
  fun keep() {
    val folder = built.get().asFile
    folder.deleteRecursively()
    keep(compiled(), folder.resolve("classes"))
    keep(classesIn(others), folder.resolve("others"))
  }
}
