import Foundation

/// The body is text, or base64 in bytes when it isn't UTF-8.
private struct Fetched: Encodable { let status: Int; let statusText: String; let url: String; let headers: [[String]]; let body: String?; let bytes: String? }

extension IO {
  func fetch(_ id: Int, _ message: Outgoing) {
    guard var request = request(id, "net.fetch", message) else { return }
    request.httpMethod = message.method ?? "GET"
    if let bytes = message.bytes {
      guard let data = Data(base64Encoded: bytes) else { return refuse(id, "invalid", "The request's bytes aren't base64") }
      request.httpBody = data
    } else if let body = message.body {
      request.httpBody = Data(body.utf8)
    }
    let address = message.url ?? ""
    let redirects = Redirects(grants: grants)
    let task = engine.handlers.session.dataTask(with: request) { [self] data, response, error in
      guard lock.withLock({ fetches.removeValue(forKey: id) != nil }) else { return }
      if let refused = redirects.refused { return refuse(id, "refused", grants.missing("net.fetch", origin(refused))) }
      if redirects.exceeded { return refuse(id, "error", "\(address) redirected more than 20 times") }
      if let error { return refuse(id, failureCode(error), error.localizedDescription) }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let data = data ?? Data()
      let text = String(decoding: data, as: UTF8.self)
      let utf8 = text.utf8.elementsEqual(data)
      // As fetch decodes text: a byte order mark isn't part of it.
      let body = text.first == "\u{FEFF}" ? String(text.dropFirst()) : text
      let fetched = Fetched(status: status, statusText: HTTPURLResponse.localizedString(forStatusCode: status), url: response?.url?.absoluteString ?? address, headers: headers(response), body: utf8 ? body : nil, bytes: utf8 ? nil : data.base64EncodedString())
      answer(id, json(fetched))
    }
    task.delegate = redirects
    lock.withLock { fetches[id] = task }
    task.resume()
  }

  func cancelFetch(_ target: Int) {
    let task = lock.withLock { fetches.removeValue(forKey: target) }
    task?.cancel()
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

/// Follows a redirect only to a URL the grants allow, at most 20 of them. Any other ends the fetch refused, as a request
/// for it would be. Each hop is the first request again, changed as fetch changes it: 301 and 302 after a POST, and 303
/// after anything but GET or HEAD, become a GET without a body, and once a hop leaves the first origin, credentials stay behind.
private final class Redirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let grants: Grants
  private let lock = NSLock()
  private var to: String?
  private var tooMany = false
  private var hops = 0
  private var crossed = false
  private var toGet = false

  init(grants: Grants) {
    self.grants = grants
  }

  /// Where a redirect the grants don't allow would have gone.
  var refused: String? { lock.withLock { to } }
  var exceeded: Bool { lock.withLock { tooMany } }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
    guard let url = request.url?.standardized, grants.allowsURL("net.fetch", url.absoluteString), var next = task.originalRequest else {
      lock.withLock { to = request.url?.absoluteString ?? "" }
      task.cancel()
      return completionHandler(nil)
    }
    let (over, get, drop) = lock.withLock {
      hops += 1
      tooMany = hops > 20
      crossed = crossed || !Redirects.sameOrigin(url, next.url)
      let method = toGet ? "GET" : next.httpMethod ?? "GET"
      toGet = toGet || (response.statusCode == 303 && method != "GET" && method != "HEAD") || (response.statusCode <= 302 && method == "POST")
      return (tooMany, toGet, crossed)
    }
    if over {
      task.cancel()
      return completionHandler(nil)
    }
    next.url = request.url
    if get {
      next.httpMethod = "GET"
      next.httpBody = nil
      for name in ["Content-Type", "Content-Length", "Content-Encoding", "Content-Language", "Content-Location"] { next.setValue(nil, forHTTPHeaderField: name) }
    }
    if drop { for name in ["Authorization", "Cookie", "Proxy-Authorization"] { next.setValue(nil, forHTTPHeaderField: name) } }
    completionHandler(next)
  }

  private static func sameOrigin(_ a: URL, _ b: URL?) -> Bool {
    guard let b else { return false }
    return a.scheme?.lowercased() == b.scheme?.lowercased() && a.host()?.lowercased() == b.host()?.lowercased() && a.port == b.port
  }
}
