struct RestoreMessage: Encodable { let id: Int; let restore: [String: String] }
struct CallMessage: Encodable { let id: Int; let call: String; let model: Int?; let args: String }
struct OpenMessage: Encodable { let id: Int; let open: String; let model: Int; let args: String }
struct InputMessage: Encodable { let id: Int; let input: String; let model: Int; let value: String; let seq: Int }
/// What the device says. Each field is sent when it changes, and all of them to a new core.
struct SystemMessage: Encodable {
  let id = -1
  var active: Bool?
  var online: Bool?
  var platform: String?
  var appVersion: String?
  var locale: String?
  var timeZone: String?
}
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
  let bytes: String?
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
  // crypto.*
  let hash: String?
  let key: JWK?
  let `public`: JWK?
  let iv: String?
  let additionalData: String?
  let salt: String?
  let signature: String?
  let iterations: Int?
  let length: Int?
  let saltLength: Int?
  let namedCurve: String?
  let modulusLength: Int?
  let publicExponent: String?
}
