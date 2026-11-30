import Foundation

private struct Fetched: Encodable { let status: Int; let statusText: String; let url: String; let headers: [[String]]; let body: String }

extension IO {
  func fetch(_ id: Int, _ message: Outgoing) {
    guard var request = request(id, "net.fetch", message) else { return }
    request.httpMethod = message.method ?? "GET"
    if let body = message.body { request.httpBody = Data(body.utf8) }
    let address = message.url ?? ""
    engine.handlers.session.dataTask(with: request) { [self] data, response, error in
      if let error { return refuse(id, failureCode(error), error.localizedDescription) }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let fetched = Fetched(status: status, statusText: HTTPURLResponse.localizedString(forStatusCode: status), url: response?.url?.absoluteString ?? address, headers: headers(response), body: String(decoding: data ?? Data(), as: UTF8.self))
      answer(id, json(fetched))
    }.resume()
  }

  private func failureCode(_ error: any Error) -> String {
    guard let error = error as? URLError else { return "error" }
    if error.code == .timedOut { return "timeout" }
    return [.notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost].contains(error.code) ? "offline" : "error"
  }

  /// URLSession joins Set-Cookie headers with commas, as dates have, so they're parsed and sent one each.
  private func headers(_ response: URLResponse?) -> [[String]] {
    let fields = ((response as? HTTPURLResponse)?.allHeaderFields ?? [:]).map { (String(describing: $0.key), String(describing: $0.value)) }
    var headers = fields.filter { $0.0.lowercased() != "set-cookie" }.map { [$0.0, $0.1] }
    guard let url = response?.url else { return headers }
    for cookie in HTTPCookie.cookies(withResponseHeaderFields: Dictionary(fields, uniquingKeysWith: { $1 }), for: url) {
      let gone = cookie.expiresDate.map { $0 <= .now } ?? false
      headers.append(["set-cookie", "\(cookie.name)=\(cookie.value)\(gone ? "; Max-Age=0" : "")"])
    }
    return headers
  }
}
