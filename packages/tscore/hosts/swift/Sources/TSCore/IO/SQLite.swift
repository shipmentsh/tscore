import Foundation
import SQLite3

private struct RunResult: Encodable { let changes: Int; let lastInsertRowid: Int64 }

/// SQLite, on the core's thread.
extension IO {
  func sqlite(_ id: Int, _ message: Outgoing) {
    do {
      switch message.op {
      case "sqlite.open":
        let path = message.path ?? ""
        let file = try appFile(path)
        guard grants.allows("sqlite.open", path) else { return refuse(id, "refused", grants.missing("sqlite.open", path)) }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        answer(id, String(try open(file)))
      case "sqlite.exec":
        let db = try database(message)
        guard sqlite3_exec(db, message.sql ?? "", nil, nil, nil) == SQLITE_OK else { throw SQLiteError(db) }
        answer(id, "null")
      case "sqlite.run":
        let db = try database(message)
        _ = try rows(db, message)
        answer(id, json(RunResult(changes: Int(sqlite3_changes(db)), lastInsertRowid: sqlite3_last_insert_rowid(db))))
      case "sqlite.get":
        if let first = try rows(try database(message), message, limit: 1).first {
          answer(id, json(first))
        } else {
          answer(id, "null")
        }
      case "sqlite.all":
        answer(id, json(try rows(try database(message), message)))
      default:
        let db = try database(message)
        databases[message.db ?? 0] = nil
        sqlite3_close(db)
        answer(id, "null")
      }
    } catch let refusal as Refusal {
      refuse(id, refusal.code, refusal.message)
    } catch {
      refuse(id, "error", String(describing: error))
    }
  }

  private func open(_ file: URL) throws -> Int {
    var db: OpaquePointer?
    guard sqlite3_open(file.path, &db) == SQLITE_OK, let db else {
      defer { sqlite3_close(db) }
      throw SQLiteError(db)
    }
    lastDatabase += 1
    databases[lastDatabase] = db
    return lastDatabase
  }

  private func database(_ message: Outgoing) throws -> OpaquePointer {
    guard let db = databases[message.db ?? 0] else { throw SQLiteError(message: "The database is closed") }
    return db
  }

  private func rows(_ db: OpaquePointer, _ message: Outgoing, limit: Int? = nil) throws -> [[String: SQLValue]] {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, message.sql ?? "", -1, &statement, nil) == SQLITE_OK, let statement else { throw SQLiteError(db) }
    defer { sqlite3_finalize(statement) }
    bind(statement, message.params ?? [])
    var result: [[String: SQLValue]] = []
    while true {
      let step = sqlite3_step(statement)
      if step == SQLITE_DONE { return result }
      guard step == SQLITE_ROW else { throw SQLiteError(db) }
      result.append(row(statement))
      if let limit, result.count >= limit { return result }
    }
  }

  private func bind(_ statement: OpaquePointer, _ params: [SQLValue]) {
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (index, value) in params.enumerated() {
      let at = Int32(index + 1)
      switch value {
      case .null: sqlite3_bind_null(statement, at)
      case .integer(let number): sqlite3_bind_int64(statement, at, number)
      case .real(let number): sqlite3_bind_double(statement, at, number)
      case .text(let text): sqlite3_bind_text(statement, at, text, -1, transient)
      // An empty blob's pointer is nil, which SQLite would bind as NULL.
      case .bytes(let data) where data.isEmpty: sqlite3_bind_zeroblob(statement, at, 0)
      case .bytes(let data): data.withUnsafeBytes { _ = sqlite3_bind_blob(statement, at, $0.baseAddress, Int32($0.count), transient) }
      }
    }
  }

  private func row(_ statement: OpaquePointer) -> [String: SQLValue] {
    var row: [String: SQLValue] = [:]
    for column in 0..<sqlite3_column_count(statement) {
      let name = String(cString: sqlite3_column_name(statement, column))
      switch sqlite3_column_type(statement, column) {
      case SQLITE_INTEGER: row[name] = .integer(sqlite3_column_int64(statement, column))
      case SQLITE_FLOAT: row[name] = .real(sqlite3_column_double(statement, column))
      case SQLITE_NULL: row[name] = .null
      case SQLITE_BLOB:
        let bytes = sqlite3_column_blob(statement, column)
        row[name] = .bytes(bytes.map { Data(bytes: $0, count: Int(sqlite3_column_bytes(statement, column))) } ?? Data())
      default: row[name] = .text(String(cString: sqlite3_column_text(statement, column)))
      }
    }
    return row
  }
}

/// A parameter or a cell: a blob travels as {"bytes": base64}.
enum SQLValue: Codable, Sendable {
  case null, integer(Int64), real(Double), text(String), bytes(Data)

  private struct Blob: Codable { let bytes: String }

  init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let number = try? container.decode(Int64.self) { self = .integer(number) }
    else if let number = try? container.decode(Double.self) { self = .real(number) }
    else if let flag = try? container.decode(Bool.self) { self = .integer(flag ? 1 : 0) }
    else if let text = try? container.decode(String.self) { self = .text(text) }
    else {
      guard let data = Data(base64Encoded: try container.decode(Blob.self).bytes) else { throw DecodingError.dataCorruptedError(in: container, debugDescription: "A blob's bytes aren't base64") }
      self = .bytes(data)
    }
  }

  func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .integer(let number): try container.encode(number)
    case .real(let number): try container.encode(number)
    case .text(let text): try container.encode(text)
    case .bytes(let data): try container.encode(Blob(bytes: data.base64EncodedString()))
    }
  }
}

struct SQLiteError: Error, CustomStringConvertible {
  let description: String

  init(_ db: OpaquePointer?) {
    description = db.map { String(cString: sqlite3_errmsg($0)) } ?? "SQLite couldn't open the database"
  }

  init(message: String) {
    description = message
  }
}
