package app.foundation.tscore.gradle

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.FieldVisitor
import org.objectweb.asm.Handle
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes

/** A file's top-level values and what makes them. */
internal fun values(bytes: ByteArray): String {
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
