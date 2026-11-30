struct RestoreMessage: Encodable { let id: Int; let restore: [String: String] }
struct CallMessage: Encodable { let id: Int; let call: String; let model: Int?; let args: String }
struct OpenMessage: Encodable { let id: Int; let open: String; let model: Int; let args: String }
struct InputMessage: Encodable { let id: Int; let input: String; let model: Int; let value: String; let seq: Int }
struct SystemMessage: Encodable { let id: Int; let active: Bool?; let online: Bool? }
struct AnswerMessage: Encodable { let id: Int; let ok: Bool; let value: String; let more: Bool? }

/// Everything the core sends: a reply, a value, or a request for I/O. Each op uses its own fields.
struct Outgoing: Decodable {
  let op: String
  let id: Int?
  let value: String?
  let name: String?
  let model: Int?
  let echo: Int?
  let args: String?
  let error: CoreError?
  let ms: Double?
  let target: Int?
  let url: String?
  let method: String?
  let headers: [[String]]?
  let body: String?
  let protocols: [String]?
  let socket: Int?
  let data: String?
  let code: Int?
  let reason: String?
  let path: String?
  let db: Int?
  let sql: String?
  let params: [SQLValue]?
  let level: String?
  let message: String?
  let replay: Bool?
}
