package app.foundation.tscore.gradle

import com.android.build.api.artifact.ScopedArtifact
import com.android.build.api.instrumentation.FramesComputationMode
import com.android.build.api.instrumentation.InstrumentationScope
import com.android.build.api.variant.AndroidComponentsExtension
import com.android.build.api.variant.ApplicationVariant
import com.android.build.api.variant.LibraryAndroidComponentsExtension
import com.android.build.api.variant.ScopedArtifacts
import com.android.build.api.variant.Variant
import java.io.File
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.component.ProjectComponentIdentifier
import org.gradle.api.artifacts.type.ArtifactTypeDefinition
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

/** Where the core is and what else it reads. The Kotlin API goes in the module's namespace unless packageName says otherwise. */
abstract class TscoreExtension {
  abstract val root: DirectoryProperty
  abstract val packageName: Property<String>
  abstract val inputs: ConfigurableFileCollection
}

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

/** app.foundation.tscore: adds the host (the :tscore project, else app.foundation:tscore from Maven) and builds the core in ../.. into every variant. */
class TscorePlugin : Plugin<Project> {
  private companion object {
    const val HOST_VERSION = "0.1.0"
    /** A module's classes as the compilers made them. */
    const val CLASSES = "tscore-classes"
  }

  override fun apply(project: Project) {
    val extension = project.extensions.create("tscore", TscoreExtension::class.java)
    extension.root.convention(project.layout.projectDirectory.dir("../.."))
    project.dependencies.add("implementation", if (project.findProject(":tscore") != null) project.dependencies.project(":tscore") else "app.foundation:tscore:$HOST_VERSION")
    project.plugins.withId("com.android.application") {
      addTasks(project, extension)
      if (project.providers.gradleProperty("tscore.swap").isPresent) followModules(project)
    }
    project.plugins.withId("com.android.library") { addTasks(project, extension) }
  }

  private fun addTasks(project: Project, extension: TscoreExtension) {
    val swaps = project.providers.gradleProperty("tscore.swap")
    project.extensions.getByType(AndroidComponentsExtension::class.java).onVariants { variant ->
      val task = project.tasks.register("tscore${variant.name.replaceFirstChar(Char::uppercase)}", TscoreBuild::class.java) {
        root.set(extension.root)
        packageName.set(extension.packageName.orElse(variant.namespace))
        release.set(variant.buildType == "release")
        // While tscore dev watches for swaps, its own watch of the core says when its API changes.
        if (swaps.orNull == "watch") onlyIf { false }
        val tscore = extension.root.dir("node_modules/tscore")
        // While tscore dev runs, a debug build gets a stand-in.
        if (variant.buildType != "release") sources.from(extension.root.file(".tscore/reload/dev"))
        sources.from(extension.root.dir("core"), tscore.map { it.dir("src") }, tscore.map { it.dir("dist") }, extension.inputs)
      }
      variant.sources.kotlin?.addGeneratedSourceDirectory(task, TscoreBuild::kotlin)
      variant.sources.jniLibs?.addGeneratedSourceDirectory(task, TscoreBuild::jni)
      if (variant.buildType != "release" && swaps.isPresent && variant is ApplicationVariant) addSwaps(project, extension, variant)
    }
  }

  /** tscore dev's own builds: their functions can be swapped while the app runs. */
  private fun addSwaps(project: Project, extension: TscoreExtension, variant: ApplicationVariant) {
    val name = variant.name.replaceFirstChar(Char::uppercase)
    val folder = extension.root.dir(".tscore/android/${variant.name}")
    swappable(variant)
    fun classes(type: String, which: (String) -> Boolean) = variant.runtimeConfiguration.incoming.artifactView {
      attributes.attribute(ArtifactTypeDefinition.ARTIFACT_TYPE_ATTRIBUTE, type)
      componentFilter { it is ProjectComponentIdentifier && which(it.projectPath) }
    }.files
    val kept = project.tasks.register("tscoreBuilt$name", TscoreBuilt::class.java) { built.set(folder) }
    val swap = project.tasks.register("tscoreSwap$name", TscoreSwap::class.java) {
      built.set(folder)
      minSdk.set(variant.minSdk.apiLevel)
      result.set(folder.map { it.file("swap.json") })
    }
    for (task in listOf(kept, swap)) {
      task.configure {
        modules.from(classes(CLASSES, followed::contains))
        others.from(classes("android-classes-jar") { it !in followed })
      }
      variant.artifacts.forScope(ScopedArtifacts.Scope.PROJECT).use(task).toGet(ScopedArtifact.POST_COMPILATION_CLASSES, CompiledTask::jars, CompiledTask::folders)
    }
  }

  private val followed = mutableSetOf<String>()

  /** The app's Android libraries swap too. One Gradle configured before the app doesn't, so a change there builds the app again. */
  private fun followModules(app: Project) {
    app.rootProject.subprojects {
      val module = this
      if (module == app || module.path == ":tscore" || module.state.executed) return@subprojects
      module.plugins.withId("com.android.library") {
        followed += module.path
        module.extensions.getByType(LibraryAndroidComponentsExtension::class.java).onVariants { variant ->
          val name = "tscoreClasses${variant.name.replaceFirstChar(Char::uppercase)}"
          // Another app in this build follows it too.
          if (name in module.tasks.names) return@onVariants
          swappable(variant)
          val classes = module.tasks.register(name, TscoreClasses::class.java) {
            copied.set(module.layout.buildDirectory.dir("tscore/${variant.name}"))
          }
          variant.artifacts.forScope(ScopedArtifacts.Scope.PROJECT).use(classes).toGet(ScopedArtifact.POST_COMPILATION_CLASSES, CompiledTask::jars, CompiledTask::folders)
          module.configurations.named("${variant.name}RuntimeElements") {
            outgoing.variants.create(CLASSES) { artifact(classes.flatMap(TscoreClasses::copied)) { type = CLASSES } }
          }
        }
      }
    }
  }

  private fun swappable(variant: Variant) {
    variant.instrumentation.transformClassesWith(SwapFactory::class.java, InstrumentationScope.PROJECT) {}
    variant.instrumentation.setAsmFramesComputationMode(FramesComputationMode.COPY_FRAMES)
  }
}
