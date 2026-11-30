package app.foundation.tscore.gradle

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.LdcInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.TypeInsnNode

/** A top-level function with its lambdas. */
internal data class UnitId(val holder: String, val name: String)

/** Its groups and remembered values in order, and the keys of the groups it starts. */
internal class Shape(val shape: String, val keys: List<Int>)

internal fun unitOf(name: String, method: String): UnitId? = when {
  holdsFunctions(name) -> UnitId(name, method.substringBefore('$'))
  else -> name.substringAfterLast('/').removePrefix(SINGLETONS).let { own ->
    val inner = own.substringAfter('$', "")
    if (inner.isEmpty()) null else UnitId(name.dropLast(inner.length + 1), inner.substringBefore('$'))
  }
}

/** While a function's shape stays the same, a swap keeps its state and its older lambdas can run the newer ones' code. */
internal fun unitsIn(classes: Map<String, ByteArray>): Map<UnitId, Shape> {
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
internal fun withGroups(bytes: ByteArray, running: ByteArray, same: (String) -> Boolean): ByteArray {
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

/** What Compose notes on a composable function and on each of its lambdas. */
private const val KEY = "Landroidx/compose/runtime/internal/FunctionKeyMeta;"
