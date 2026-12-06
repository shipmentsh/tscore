package sh.shipment.tscore

import android.util.Base64
import androidx.compose.runtime.getCurrentCompositionErrors
import androidx.compose.runtime.invalidateGroupsWithKey
import androidx.compose.runtime.mutableIntStateOf
import dalvik.system.InMemoryDexClassLoader
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.nio.ByteBuffer
import kotlinx.serialization.Serializable

/** The newest copy of a file's functions, as tscore dev swaps them while the app runs. Its builds use this; apps don't. */
class Swap private constructor(copy: Class<*>, private val built: Map<String, String>, private val shapes: Map<String, String>) {
  private val methods: Map<String, Method> = copy.declaredMethods.associateBy(::describe)

  /** Whether the copy has this function. A lambda's has to have been made by a function whose groups are the same there. */
  fun has(function: String, continuation: Any?): Boolean {
    if (function !in methods) return false
    val name = function.substringBefore('(')
    // A suspend function already running goes on where it was.
    if (continuation != null && continuation.javaClass.name.substringAfter('$', "").startsWith("$name$")) return false
    val unit = name.substringBefore('$')
    return name == unit || name == "$unit\$default" || built[unit] == shapes[unit]
  }

  fun call(function: String, arguments: Array<Any?>): Any? = try {
    methods.getValue(function).invoke(null, *arguments)
  } catch (thrown: InvocationTargetException) {
    throw thrown.targetException
  }

  @Serializable
  internal class Copied(val name: String, val copy: String, val built: Map<String, String>? = null, val shapes: Map<String, String>)

  companion object {
    private const val FIELD = "tscore\$swap"
    private const val EACH_MARK = 0x12492492
    private val composes by lazy { runCatching { Class.forName("androidx.compose.runtime.HotReloaderKt") }.isSuccess }
    /** Each file's classes that have run, the built one first, with the functions' shapes there. */
    private val running = mutableMapOf<String, MutableList<Pair<Class<*>, Map<String, String>>>>()

    /** Called in each composable function and lambda, so a swap draws it again. */
    @JvmStatic
    fun follow() {
      if (composes) Drawn.count.intValue
    }

    /** Compose's marks of a call's arguments, three bits each from the second, without those that say one is always the same. */
    @JvmStatic
    fun compared(marks: Int): Int {
      val same = marks and (marks shr 1) and EACH_MARK
      return marks and (same or (same shl 1)).inv()
    }

    /** Has the app run these copies and draw again. Gives what went wrong. On the main thread. */
    internal fun load(dex: String, classes: List<Copied>, reset: List<Int>): String? = try {
      val own = Swap::class.java.classLoader!!
      val loader = InMemoryDexClassLoader(ByteBuffer.wrap(Base64.decode(dex, Base64.DEFAULT)), own)
      val now = classes.associateBy { it.name }
      val copies = classes.associate { it.name to loader.loadClass(it.copy) }
      for (each in classes) if (each.built != null && each.name !in running) running[each.name] = mutableListOf(own.loadClass(each.name) to each.built)
      for ((name, versions) in running) {
        val each = now[name] ?: continue
        for ((version, shapes) in versions) version.getDeclaredField(FIELD).set(null, Swap(copies.getValue(name), shapes, each.shapes))
      }
      for (each in classes) running.getOrPut(each.name, ::mutableListOf) += copies.getValue(each.name) to each.shapes
      if (composes) Drawn.again(reset)
      null
    } catch (error: Throwable) {
      error.toString()
    }

    /** What the last swap's drawing threw, if it did. */
    internal fun thrown(): String? = if (composes) Drawn.thrown() else null

    private fun describe(method: Method): String =
      method.parameterTypes.joinToString("", "${method.name}(", ")${descriptor(method.returnType)}", transform = ::descriptor)

    private fun descriptor(type: Class<*>): String = when {
      type.isArray -> type.name.replace('.', '/')
      !type.isPrimitive -> "L${type.name.replace('.', '/')};"
      else -> when (type) {
        Boolean::class.javaPrimitiveType -> "Z"
        Char::class.javaPrimitiveType -> "C"
        Byte::class.javaPrimitiveType -> "B"
        Short::class.javaPrimitiveType -> "S"
        Int::class.javaPrimitiveType -> "I"
        Float::class.javaPrimitiveType -> "F"
        Long::class.javaPrimitiveType -> "J"
        Double::class.javaPrimitiveType -> "D"
        else -> "V"
      }
    }
  }
}

/** Compose, which an app may not have. */
private object Drawn {
  private const val NO_GROUP = 0x74736372
  val count = mutableIntStateOf(0)

  fun again(reset: List<Int>) {
    // From the first of these on, Compose keeps what a composable throws, and tries again at the next.
    for (key in reset + NO_GROUP) invalidateGroupsWithKey(key)
    count.intValue++
  }

  fun thrown(): String? = runCatching { getCurrentCompositionErrors().firstOrNull()?.first?.toString() }.getOrNull()
}
