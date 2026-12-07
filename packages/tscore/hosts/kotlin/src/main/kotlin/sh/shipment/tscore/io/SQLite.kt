package sh.shipment.tscore

import android.util.Base64
import androidx.sqlite.SQLITE_DATA_BLOB
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

@Serializable
private class RunResult(val changes: Long, val lastInsertRowid: Long)

/** SQLite, on the core's thread, with the SQLite build the app bundles so every device runs the same version. */
internal fun IO.sqlite(id: Int, message: Outgoing) {
  try {
    when (message.op) {
      "sqlite.open" -> {
        val path = message.path ?: ""
        val file = appFile(path) ?: return refuseInvalid(id, path)
        if (!grants.allows("sqlite.open", path)) return refuse(id, "refused", grants.missing("sqlite.open", path))
        file.parentFile?.mkdirs()
        databases[++lastDatabase] = driver.open(file.path)
        answer(id, true, lastDatabase.toString())
      }
      "sqlite.exec" -> {
        val db = database(message)
        for (sql in statements(message.sql ?: "")) db.prepare(sql).use { it.step() }
        answer(id, true, "null")
      }
      "sqlite.run" -> answer(id, true, Engine.json.encodeToString(RunResult.serializer(), runStatement(database(message), message)))
      "sqlite.get" -> answer(id, true, rows(database(message), message, limit = 1).firstOrNull()?.toString() ?: "null")
      "sqlite.all" -> answer(id, true, rows(database(message), message).toString())
      else -> {
        databases.remove(message.db)?.close()
        answer(id, true, "null")
      }
    }
  } catch (error: Exception) {
    refuse(id, "error", error.message ?: error.toString())
  }
}

private fun IO.database(message: Outgoing) = databases[message.db] ?: throw IllegalStateException("The database is closed")

private fun runStatement(db: SQLiteConnection, message: Outgoing): RunResult {
  db.prepare(message.sql ?: "").use { statement ->
    bindAll(statement, message)
    while (statement.step()) continue
  }
  return db.prepare("select changes(), last_insert_rowid()").use { it.step(); RunResult(it.getLong(0), it.getLong(1)) }
}

private fun rows(db: SQLiteConnection, message: Outgoing, limit: Int? = null) = db.prepare(message.sql ?: "").use { statement ->
  bindAll(statement, message)
  val names = statement.getColumnNames()
  var count = 0
  buildJsonArray {
    while (statement.step()) {
      addJsonObject {
        for ((column, name) in names.withIndex()) {
          put(name, when (statement.getColumnType(column)) {
            SQLITE_DATA_INTEGER -> JsonPrimitive(statement.getLong(column))
            SQLITE_DATA_FLOAT -> JsonPrimitive(statement.getDouble(column))
            SQLITE_DATA_NULL -> JsonNull
            SQLITE_DATA_BLOB -> buildJsonObject { put("bytes", Base64.encodeToString(statement.getBlob(column), Base64.NO_WRAP)) }
            else -> JsonPrimitive(statement.getText(column))
          })
        }
      }
      count += 1
      if (limit != null && count >= limit) break
    }
  }
}

private fun bindAll(statement: SQLiteStatement, message: Outgoing) {
  message.params.orEmpty().forEachIndexed { index, value -> bind(statement, index + 1, value) }
}

private fun bind(statement: SQLiteStatement, at: Int, value: JsonElement) {
  if (value is JsonObject) return statement.bindBlob(at, Base64.decode(value["bytes"]?.jsonPrimitive?.content ?: "", Base64.DEFAULT))
  val primitive = value as? JsonPrimitive
  if (primitive == null || primitive is JsonNull) return statement.bindNull(at)
  if (primitive.isString) return statement.bindText(at, primitive.content)
  primitive.longOrNull?.let { return statement.bindLong(at, it) }
  primitive.doubleOrNull?.let { return statement.bindDouble(at, it) }
  primitive.booleanOrNull?.let { return statement.bindLong(at, if (it) 1 else 0) }
  statement.bindText(at, primitive.content)
}

/**
 * Splits SQL into statements the way SQLite's sqlite3_complete reads it: a semicolon ends one unless it's in a
 * string, a quoted name or a comment, or inside a trigger, which ends at a semicolon whose statement is only END.
 */
internal fun statements(sql: String): List<String> {
  val found = mutableListOf<String>()
  var start = 0
  var i = 0
  var words = mutableListOf<String>()
  // The words since the last semicolon, so a CASE's END inside a trigger doesn't end it.
  var since = 0
  fun inTrigger() = words.size >= 2 && words[0] == "CREATE" && (words[1] == "TRIGGER" || (words.getOrNull(2) == "TRIGGER" && words[1].startsWith("TEMP")))
  while (i < sql.length) {
    val c = sql[i]
    when {
      c == '\'' || c == '"' || c == '`' || c == '[' -> {
        val close = if (c == '[') ']' else c
        i = sql.indexOf(close, i + 1).let { if (it == -1) sql.length else it }
      }
      c == '-' && sql.startsWith("--", i) -> i = sql.indexOf('\n', i).let { if (it == -1) sql.length else it }
      c == '/' && sql.startsWith("/*", i) -> i = sql.indexOf("*/", i + 2).let { if (it == -1) sql.length else it + 1 }
      c.isLetter() || c == '_' -> {
        val end = (i until sql.length).firstOrNull { !sql[it].isLetterOrDigit() && sql[it] != '_' } ?: sql.length
        words += sql.substring(i, end).uppercase()
        i = end - 1
      }
      c == ';' && (!inTrigger() || (words.size - since == 1 && words.last() == "END")) -> {
        sql.substring(start, i + 1).takeIf { it.isNotBlank() }?.let(found::add)
        start = i + 1
        words = mutableListOf()
        since = 0
      }
      c == ';' -> since = words.size
    }
    i++
  }
  sql.substring(start).takeIf { it.isNotBlank() }?.let(found::add)
  return found
}
