package app.foundation.tscore.gradle

import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes
import org.objectweb.asm.Type
import org.objectweb.asm.tree.InsnList
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.VarInsnNode

/**
 * Compose has a composable skip an argument it knows is always the same, such as a literal. A swap changes literals, so
 * each call here says nothing about its arguments, and the composable compares them.
 */
internal class Compared(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?, private val next: MethodVisitor) : MethodNode(Opcodes.ASM9, access, name, descriptor, signature, exceptions) {
  override fun visitEnd() {
    for (call in instructions.toArray()) if (call is MethodInsnNode && call.owner != COMPOSER && "L$COMPOSER;" in call.desc) compare(call)
    accept(next)
  }

  private fun compare(call: MethodInsnNode) {
    val types = Type.getArgumentTypes(call.desc)
    val composer = types.indexOfLast { it.internalName == COMPOSER }
    val ints = types.drop(composer + 1)
    if (ints.any { it.sort != Type.INT }) return
    // The arguments' marks, ten to an int, come before the ints that say which have their defaults.
    val marks = maxOf(1, (composer + (if (call.opcode == Opcodes.INVOKESTATIC) 0 else 1) + 9) / 10)
    val first = ints.size - marks
    if (first < 0) return
    val before = InsnList()
    for (i in 0 until first) before.add(VarInsnNode(Opcodes.ISTORE, maxLocals + i))
    for (i in 1 until marks) before.add(VarInsnNode(Opcodes.ISTORE, maxLocals + first + i))
    before.add(MethodInsnNode(Opcodes.INVOKESTATIC, SWAP, "compared", "(I)I", false))
    for (i in marks - 1 downTo 1) {
      before.add(VarInsnNode(Opcodes.ILOAD, maxLocals + first + i))
      before.add(MethodInsnNode(Opcodes.INVOKESTATIC, SWAP, "compared", "(I)I", false))
    }
    for (i in first - 1 downTo 0) before.add(VarInsnNode(Opcodes.ILOAD, maxLocals + i))
    held = maxOf(held, first + marks)
    instructions.insertBefore(call, before)
  }

  private var held = 0

  override fun accept(visitor: MethodVisitor) {
    maxLocals += held
    super.accept(visitor)
  }
}
