package app.foundation.tscore.gradle

import com.android.tools.r8.ByteDataView
import com.android.tools.r8.CompilationMode
import com.android.tools.r8.D8
import com.android.tools.r8.D8Command
import com.android.tools.r8.DexIndexedConsumer
import com.android.tools.r8.DiagnosticsHandler
import com.android.tools.r8.origin.Origin
import groovy.json.JsonOutput
import java.io.File
import java.util.Base64
import java.util.zip.ZipFile
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.Directory
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFile
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault
import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.FieldVisitor
import org.objectweb.asm.Handle
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes
import org.objectweb.asm.commons.ClassRemapper
import org.objectweb.asm.commons.Remapper
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.LdcInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.TypeInsnNode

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

/**
 * Compiles a copy of each file whose functions changed since the app was built, for the app to run instead. Says why when a
 * copy can't hold the change, so tscore dev builds the app again.
 */
@DisableCachingByDefault
abstract class TscoreSwap : AppTask() {
  @get:Input abstract val minSdk: Property<Int>
  @get:OutputFile abstract val result: RegularFileProperty

  @TaskAction
  fun swap() {
    val answer = try {
      changes()
    } catch (refused: Refused) {
      mapOf("why" to refused.message)
    }
    result.get().asFile.writeText(JsonOutput.toJson(answer))
  }

  private class Refused(why: String) : Exception(why)

  private fun changes(): Map<String, Any?> {
    val folder = built.get().asFile
    val before = classesIn(folder.resolve("classes"))
    val now = compiled()
    changedIn(classesIn(folder.resolve("others")), classesIn(others)).firstOrNull()?.let(::refuse)
    val changed = changedIn(before, now)
    val last = folder.resolve("last")
    val lastCopied = classesIn(last.resolve("classes"))
    val lastFiles = lastCopied.keys.map(::functionsOf).toSet()
    val files = changed.map { functionsOf(it) ?: refuse(it) } + lastFiles
    val copied = now.filterKeys { functionsOf(it) in files }
    if (copied.keys == lastCopied.keys && copied.all { (name, bytes) -> bytes contentEquals lastCopied[name] }) return mapOf("same" to true)
    val running = before.filterKeys { functionsOf(it) in files && functionsOf(it) !in lastFiles } + classesIn(last.resolve("running"))
    val units = unitsIn(copied)
    val runningUnits = unitsIn(running)
    val builtUnits = unitsIn(before.filterKeys { functionsOf(it) in files })
    fun same(id: UnitId) = units[id]?.shape == runningUnits[id]?.shape
    val next = copied.mapValues { (name, bytes) -> running[name]?.let { withGroups(bytes, it) { method -> unitOf(name, method)?.let(::same) == true } } ?: bytes }
    val number = (last.resolve("number").takeIf { it.exists() }?.readText()?.toInt() ?: 0) + 1
    val names = next.keys.associateWith { renamed(it, number) }
    val keeps = next.filter { (name, bytes) -> holdsFunctions(name) && SINGLETONS !in name && before[name]?.let(::values) == values(bytes) }.keys
    val dex = dex(next.map { (_, bytes) -> copy(bytes, names, keeps) })
    fun shapes(all: Map<UnitId, Shape>, holder: String) = all.filterKeys { it.holder == holder }.entries.associate { (id, unit) -> id.name to unit.shape }
    val classes = next.keys.filter(::holdsFunctions).map { name ->
      mapOf(
        "name" to name.replace('/', '.'),
        "copy" to names.getValue(name).replace('/', '.'),
        "built" to if (name in before) shapes(builtUnits, name) else null,
        "shapes" to shapes(units, name),
      )
    }
    val reset = runningUnits.filterKeys { !same(it) }.flatMap { it.value.keys }
    last.deleteRecursively()
    keep(copied, last.resolve("classes"))
    keep(next, last.resolve("running"))
    last.resolve("number").writeText("$number")
    return mapOf("dex" to Base64.getEncoder().encodeToString(dex), "classes" to classes, "reset" to reset)
  }

  private fun changedIn(before: Map<String, ByteArray>, now: Map<String, ByteArray>) =
    (before.keys + now.keys).filter { name -> !(before[name] contentEquals now[name]) }

  private fun refuse(name: String): Nothing = throw Refused("${name.substringAfterLast('/')} changed")

  private fun renamed(name: String, number: Int): String {
    val file = functionsOf(name)!!
    val own = file.substringAfterLast('/')
    val start = name.indexOf(own, file.length - own.length)
    return name.substring(0, start + own.length) + "__$number" + name.substring(start + own.length)
  }

  /** A class under its copy's name, with the app's own top-level values where what makes them hasn't changed. */
  private fun copy(bytes: ByteArray, names: Map<String, String>, keeps: Set<String>): ByteArray {
    val reader = ClassReader(bytes)
    val kept = reader.className in keeps
    val writer = ClassWriter(0)
    val built = object : ClassVisitor(Opcodes.ASM9, writer) {
      private val owners = keeps.associateBy(names::getValue)

      override fun visitMethod(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?) =
        object : MethodVisitor(Opcodes.ASM9, super.visitMethod(access, name, descriptor, signature, exceptions)) {
          override fun visitFieldInsn(opcode: Int, owner: String, name: String, descriptor: String) =
            super.visitFieldInsn(opcode, if (name == SWAP_FIELD) owner else owners[owner] ?: owner, name, descriptor)
        }
    }
    val renaming = object : Remapper(Opcodes.ASM9) {
      override fun map(internalName: String) = names[internalName] ?: internalName
    }
    val changing = object : ClassVisitor(Opcodes.ASM9, Swappable(ClassRemapper(built, renaming))) {
      override fun visitField(access: Int, name: String, descriptor: String, signature: String?, value: Any?): FieldVisitor? =
        if (kept && access and Opcodes.ACC_STATIC != 0) null else super.visitField(access, name, descriptor, signature, value)

      override fun visitMethod(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?): MethodVisitor? =
        if (kept && name == "<clinit>") null else super.visitMethod(access, name, descriptor, signature, exceptions)
    }
    reader.accept(changing, ClassReader.EXPAND_FRAMES)
    return writer.toByteArray()
  }

  private fun dex(classes: List<ByteArray>): ByteArray {
    val made = mutableListOf<ByteArray>()
    val consumer = object : DexIndexedConsumer.ForwardingConsumer(null) {
      override fun accept(fileIndex: Int, data: ByteDataView, descriptors: Set<String>, handler: DiagnosticsHandler) {
        synchronized(made) { made += data.copyByteData() }
      }
    }
    val command = D8Command.builder().setMode(CompilationMode.DEBUG).setMinApiLevel(minSdk.get()).setProgramConsumer(consumer)
    for (bytes in classes) command.addClassProgramData(bytes, Origin.unknown())
    D8.run(command.build())
    return made.singleOrNull() ?: throw Refused("too much changed")
  }
}

/** A top-level function with its lambdas. */
internal data class UnitId(val holder: String, val name: String)

/** Its groups and remembered values in order, and the keys of the groups it starts. */
internal class Shape(val shape: String, val keys: List<Int>)

private fun unitOf(name: String, method: String): UnitId? = when {
  holdsFunctions(name) -> UnitId(name, method.substringBefore('$'))
  else -> name.substringAfterLast('/').removePrefix(SINGLETONS).let { own ->
    val inner = own.substringAfter('$', "")
    if (inner.isEmpty()) null else UnitId(name.dropLast(inner.length + 1), inner.substringBefore('$'))
  }
}

/** While a function's shape stays the same, a swap keeps its state and its older lambdas can run the newer ones' code. */
private fun unitsIn(classes: Map<String, ByteArray>): Map<UnitId, Shape> {
  val lines = mutableMapOf<UnitId, MutableList<String>>()
  val keys = mutableMapOf<UnitId, MutableList<Int>>()
  for ((className, bytes) in classes) {
    val holds = holdsFunctions(className)
    for (method in nodeOf(bytes).methods) {
      if (holds && (method.access and Opcodes.ACC_STATIC == 0 || method.name.startsWith("access$")) || method.name == "<clinit>") continue
      val unit = unitOf(className, method.name) ?: continue
      val seen = method.instructions.mapNotNull { if (it is MethodInsnNode) groupLine(it) else null }
      if (holds) lines.getOrPut(unit, ::mutableListOf) += (listOf(method.name + method.desc) + seen + casts(method)).joinToString("\n")
      else if (seen.isNotEmpty()) lines.getOrPut(unit, ::mutableListOf) += (listOf("$className.${method.name}${method.desc}") + seen).joinToString("\n")
      if (holds && (method.name == unit.name || method.name == "${unit.name}\$lambda$0")) keys.getOrPut(unit, ::mutableListOf) += keysOf(method)
    }
  }
  return lines.mapValues { (unit, methods) -> Shape(methods.sorted().joinToString("\n").hashCode().toString(36), keys[unit].orEmpty()) }
}

/** What a call does to the groups and remembered values of the function it's in, if anything. */
private fun groupLine(call: MethodInsnNode): String? {
  if (call.owner == COMPOSER) {
    // The keys of replaceable groups are where they are in the source, so they change with any edit before them.
    val key = if (call.name.startsWith("start") && !replaces(call)) (call.previous as? LdcInsnNode)?.cst else null
    return "${call.name} ${key ?: ""}"
  }
  if (call.name.startsWith("getLambda$") && SINGLETONS in call.owner) return call.name
  // A composable that gives nothing back has a group of its own.
  val grouped = call.desc.endsWith("V") && !call.owner.startsWith("androidx/compose/runtime/")
  return if ("L$COMPOSER;" in call.desc && !grouped) "${call.owner}.${call.name}${call.desc}" else null
}

private fun replaces(call: MethodInsnNode) = call.owner == COMPOSER && call.name.startsWith("startReplace")

private fun casts(method: MethodNode) = method.instructions.mapNotNull { if (it.opcode == Opcodes.CHECKCAST) "as ${(it as TypeInsnNode).desc}" else null }

private fun keysOf(method: MethodNode): List<Int> =
  (method.visibleAnnotations.orEmpty() + method.invisibleAnnotations.orEmpty()).filter { it.desc == KEY }.mapNotNull { note -> note.values.chunked(2).firstOrNull { it[0] == "key" }?.get(1) as? Int }

/** A class with the keys its replaceable groups have in the running one, so what's in them keeps its state. */
private fun withGroups(bytes: ByteArray, running: ByteArray, same: (String) -> Boolean): ByteArray {
  fun keys(method: MethodNode) = method.instructions.mapNotNull { if (it is MethodInsnNode && replaces(it)) it.previous as? LdcInsnNode else null }
  val before = nodeOf(running).methods.associate { it.name + it.desc to keys(it) }
  val node = nodeOf(bytes)
  for (method in node.methods) {
    val now = keys(method)
    val then = before[method.name + method.desc] ?: continue
    if (now.size == then.size && same(method.name)) for ((key, old) in now.zip(then)) key.cst = old.cst
  }
  return ClassWriter(0).also(node::accept).toByteArray()
}

private fun nodeOf(bytes: ByteArray) = ClassNode().also { ClassReader(bytes).accept(it, 0) }

/** A file's top-level values and what makes them. */
private fun values(bytes: ByteArray): String {
  val found = mutableListOf<String>()
  ClassReader(bytes).accept(
    object : ClassVisitor(Opcodes.ASM9) {
      override fun visitField(access: Int, name: String, descriptor: String, signature: String?, value: Any?): FieldVisitor? {
        if (access and Opcodes.ACC_STATIC != 0) found += "$name $descriptor $value"
        return null
      }

      override fun visitMethod(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?): MethodVisitor? =
        if (name == "<clinit>") Instructions(found) else null
    },
    ClassReader.SKIP_FRAMES or ClassReader.SKIP_DEBUG,
  )
  return found.joinToString("\n")
}

private class Instructions(private val found: MutableList<String>) : MethodVisitor(Opcodes.ASM9) {
  override fun visitInsn(opcode: Int) = add(opcode)

  override fun visitIntInsn(opcode: Int, operand: Int) = add(opcode, operand)

  override fun visitVarInsn(opcode: Int, index: Int) = add(opcode, index)

  override fun visitTypeInsn(opcode: Int, type: String) = add(opcode, type)

  override fun visitFieldInsn(opcode: Int, owner: String, name: String, descriptor: String) = add(opcode, owner, name, descriptor)

  override fun visitMethodInsn(opcode: Int, owner: String, name: String, descriptor: String, isInterface: Boolean) = add(opcode, owner, name, descriptor)

  override fun visitInvokeDynamicInsn(name: String, descriptor: String, handle: Handle, vararg arguments: Any?) = add(name, descriptor, *arguments)

  override fun visitLdcInsn(value: Any?) = add(value)

  private fun add(vararg parts: Any?) {
    found += parts.joinToString(" ")
  }
}

/** What Compose notes on a composable function and on each of its lambdas. */
private const val KEY = "Landroidx/compose/runtime/internal/FunctionKeyMeta;"
