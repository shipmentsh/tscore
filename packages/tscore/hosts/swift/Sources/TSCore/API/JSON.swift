import Foundation

extension Engine {
  /// Shared, since making a decoder costs more than most of the values it reads.
  static let decoder = JSONDecoder()

  public static func arguments(_ values: any Encodable...) -> String {
    "[\(values.map { json($0) }.joined(separator: ","))]"
  }

  public static func encode(_ value: some Encodable) -> String {
    json(value)
  }

  public static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try decoder.decode(type, from: Data(json.utf8))
  }

  /// Fails when the JSON object has a field the type doesn't: a stray spread, or the types and the data drifting apart.
  public static func exactFields(_ decoder: any Decoder, _ fields: Set<String>) throws {
    let container = try decoder.container(keyedBy: AnyKey.self)
    for key in container.allKeys where !fields.contains(key.stringValue) {
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath + [key], debugDescription: "\(key.stringValue) isn't a field of this type"))
    }
  }
}

private let encoder = JSONEncoder()

func json(_ value: some Encodable) -> String {
  String(decoding: (try? encoder.encode(value)) ?? Data("null".utf8), as: UTF8.self)
}

private struct AnyKey: CodingKey {
  let stringValue: String
  var intValue: Int? { nil }
  init(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}
