package app.foundation.tscore.gradle

import com.android.tools.r8.ByteDataView
import com.android.tools.r8.CompilationMode
import com.android.tools.r8.D8
import com.android.tools.r8.D8Command
import com.android.tools.r8.DexIndexedConsumer
import com.android.tools.r8.DiagnosticsHandler
import com.android.tools.r8.origin.Origin
import groovy.json.JsonOutput
import java.util.Base64
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault
import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.FieldVisitor
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes
import org.objectweb.asm.commons.ClassRemapper
import org.objectweb.asm.commons.Remapper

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
