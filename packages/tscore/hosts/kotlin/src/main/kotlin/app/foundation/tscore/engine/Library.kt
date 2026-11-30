package app.foundation.tscore

/** A compiled core's native functions. The generated Kotlin implements it; apps don't. Each returns what the core sent during that turn. */
interface CoreLibrary {
  fun start(): ByteArray

  fun receive(message: ByteArray): ByteArray
}
