package app.foundation.tscore.gradle

import com.android.build.api.instrumentation.AsmClassVisitorFactory
import com.android.build.api.instrumentation.ClassContext
import com.android.build.api.instrumentation.ClassData
import com.android.build.api.instrumentation.InstrumentationParameters
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.Label
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes
import org.objectweb.asm.Type
import org.objectweb.asm.tree.InsnList
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.VarInsnNode

/** Has tscore dev's debug builds run newer copies of top-level functions once it sends them. */
abstract class SwapFactory : AsmClassVisitorFactory<InstrumentationParameters.None> {
  override fun createClassVisitor(classContext: ClassContext, nextClassVisitor: ClassVisitor): ClassVisitor = Swappable(nextClassVisitor)

  override fun isInstrumentable(classData: ClassData) = true
}

/** Whether a class is a file's top-level functions, or the composable lambdas Compose keeps apart from them. */
internal fun holdsFunctions(name: String): Boolean = simple(name).removePrefix(SINGLETONS).let { it.endsWith("Kt") && '$' !in it }

/** The class a file's functions are in, for it and for each class the compiler made for its lambdas. */
internal fun functionsOf(name: String): String? {
  val own = simple(name).removePrefix(SINGLETONS).substringBefore('$')
  return if (own.endsWith("Kt")) name.dropLast(simple(name).length) + own else null
}

private fun simple(name: String) = name.substringAfterLast('/')

internal const val SINGLETONS = "ComposableSingletons$"
internal const val SWAP_FIELD = "tscore\$swap"
/** What callNewer puts on the stack at most. */
private const val CALL_STACK = 7
private const val SWAP = "app/foundation/tscore/Swap"
private const val SWAP_DESCRIPTOR = "L$SWAP;"
internal const val COMPOSER = "androidx/compose/runtime/Composer"
private const val CONTINUED = "Lkotlin/coroutines/Continuation;)Ljava/lang/Object;"

/**
 * Starts each top-level function by asking for a newer copy, and has what calls it follow swaps, so a swap draws it again.
 * A copy is in another class loader, so what it reaches is made public. Reads classes with their frames expanded.
 */
internal class Swappable(next: ClassVisitor) : ClassVisitor(Opcodes.ASM9, next) {
  private var name = ""
  private var functions = false

  override fun visit(version: Int, access: Int, name: String, signature: String?, superName: String?, interfaces: Array<out String>?) {
    this.name = name
    functions = holdsFunctions(name)
    super.visit(version, access or Opcodes.ACC_PUBLIC, name, signature, superName, interfaces)
    if (functions) visitField(Opcodes.ACC_PUBLIC or Opcodes.ACC_STATIC or Opcodes.ACC_VOLATILE or Opcodes.ACC_SYNTHETIC, SWAP_FIELD, SWAP_DESCRIPTOR, null, null)?.visitEnd()
  }

  override fun visitField(access: Int, name: String, descriptor: String, signature: String?, value: Any?) =
    super.visitField(if (functions) opened(access) else access, name, descriptor, signature, value)

  override fun visitMethod(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?): MethodVisitor? {
    val static = access and Opcodes.ACC_STATIC != 0
    val method = super.visitMethod(if (functions && static && name != "<clinit>") opened(access) else access, name, descriptor, signature, exceptions)
    if (method == null) return null
    val compared = Compared(access, name, descriptor, signature, exceptions, method)
    return if (functions && static && name != "<clinit>") Function(compared, name, descriptor) else compared
  }

  private fun opened(access: Int) = access and (Opcodes.ACC_PRIVATE or Opcodes.ACC_PROTECTED).inv() or Opcodes.ACC_PUBLIC

  private inner class Function(next: MethodVisitor, private val method: String, private val descriptor: String) : MethodVisitor(Opcodes.ASM9, next) {
    override fun visitCode() {
      super.visitCode()
      val built = Label()
      visitFieldInsn(Opcodes.GETSTATIC, name, SWAP_FIELD, SWAP_DESCRIPTOR)
      visitJumpInsn(Opcodes.IFNULL, built)
      visitFieldInsn(Opcodes.GETSTATIC, name, SWAP_FIELD, SWAP_DESCRIPTOR)
      visitLdcInsn(method + descriptor)
      if (descriptor.endsWith(CONTINUED)) visitVarInsn(Opcodes.ALOAD, Type.getArgumentsAndReturnSizes(descriptor).shr(2) - 2) else visitInsn(Opcodes.ACONST_NULL)
      visitMethodInsn(Opcodes.INVOKEVIRTUAL, SWAP, "has", "(Ljava/lang/String;Ljava/lang/Object;)Z", false)
      visitJumpInsn(Opcodes.IFEQ, built)
      callNewer()
      visitLabel(built)
      val locals = Type.getArgumentTypes(descriptor).map(::frameType).toTypedArray()
      visitFrame(Opcodes.F_NEW, locals.size, locals, 0, emptyArray())
      visitInsn(Opcodes.NOP)
      follow()
    }

    private fun follow() = super.visitMethodInsn(Opcodes.INVOKESTATIC, SWAP, "follow", "()V", false)

    private fun callNewer() {
      visitFieldInsn(Opcodes.GETSTATIC, name, SWAP_FIELD, SWAP_DESCRIPTOR)
      visitLdcInsn(method + descriptor)
      val types = Type.getArgumentTypes(descriptor)
      push(types.size)
      visitTypeInsn(Opcodes.ANEWARRAY, "java/lang/Object")
      var local = 0
      for ((i, type) in types.withIndex()) {
        visitInsn(Opcodes.DUP)
        push(i)
        visitVarInsn(type.getOpcode(Opcodes.ILOAD), local)
        local += type.size
        boxes[type.sort]?.let { box -> visitMethodInsn(Opcodes.INVOKESTATIC, box.name, "valueOf", "(${type.descriptor})L${box.name};", false) }
        visitInsn(Opcodes.AASTORE)
      }
      visitMethodInsn(Opcodes.INVOKEVIRTUAL, SWAP, "call", "(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/Object;", false)
      val returned = Type.getReturnType(descriptor)
      val box = boxes[returned.sort]
      when {
        returned.sort == Type.VOID -> visitInsn(Opcodes.POP)
        box != null -> {
          visitTypeInsn(Opcodes.CHECKCAST, box.name)
          visitMethodInsn(Opcodes.INVOKEVIRTUAL, box.name, box.value, "()${returned.descriptor}", false)
        }
        else -> visitTypeInsn(Opcodes.CHECKCAST, returned.internalName)
      }
      visitInsn(returned.getOpcode(Opcodes.IRETURN))
    }

    private fun frameType(type: Type): Any = when (type.sort) {
      Type.BOOLEAN, Type.CHAR, Type.BYTE, Type.SHORT, Type.INT -> Opcodes.INTEGER
      Type.FLOAT -> Opcodes.FLOAT
      Type.LONG -> Opcodes.LONG
      Type.DOUBLE -> Opcodes.DOUBLE
      else -> type.internalName
    }

    private fun push(value: Int) = if (value <= 5) visitInsn(Opcodes.ICONST_0 + value) else visitIntInsn(Opcodes.BIPUSH, value)

    override fun visitMaxs(maxStack: Int, maxLocals: Int) = super.visitMaxs(maxOf(maxStack, CALL_STACK), maxLocals)

    /** Again in a composable's own scope: until there it's in its caller's. */
    override fun visitMethodInsn(opcode: Int, owner: String, name: String, descriptor: String, isInterface: Boolean) {
      super.visitMethodInsn(opcode, owner, name, descriptor, isInterface)
      if (name == "startRestartGroup") follow()
    }
  }

  /**
   * Compose has a composable skip an argument it knows is always the same, such as a literal. A swap changes literals, so
   * each call here says nothing about its arguments, and the composable compares them.
   */
  private class Compared(access: Int, name: String, descriptor: String, signature: String?, exceptions: Array<out String>?, private val next: MethodVisitor) : MethodNode(Opcodes.ASM9, access, name, descriptor, signature, exceptions) {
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

  private class Box(val name: String, val value: String)

  private companion object {
    val boxes = mapOf(
      Type.BOOLEAN to Box("java/lang/Boolean", "booleanValue"),
      Type.CHAR to Box("java/lang/Character", "charValue"),
      Type.BYTE to Box("java/lang/Byte", "byteValue"),
      Type.SHORT to Box("java/lang/Short", "shortValue"),
      Type.INT to Box("java/lang/Integer", "intValue"),
      Type.FLOAT to Box("java/lang/Float", "floatValue"),
      Type.LONG to Box("java/lang/Long", "longValue"),
      Type.DOUBLE to Box("java/lang/Double", "doubleValue"),
    )
  }
}
