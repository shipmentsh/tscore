import Foundation

fileprivate struct News: Encodable { let type: String; var data: String? = nil; var code: Int? = nil; var reason: String? = nil }

extension IO {
  func openSocket(_ id: Int, _ message: Outgoing) {
    guard var request = request(id, "net.websocket", message) else { return }
    if let protocols = message.protocols, !protocols.isEmpty { request.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol") }
    let task = engine.handlers.session.webSocketTask(with: request)
    task.delegate = SocketEvents(io: self, id: id)
    lock.withLock { sockets[id] = task }
    task.resume()
    listen(id, task)
  }

  private func listen(_ id: Int, _ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)): news(id, News(type: "message", data: text))
      case .success(.data(let data)): news(id, News(type: "message", data: String(decoding: data, as: UTF8.self)))
      case .success: break
      case .failure:
        return closed(id, code: task.closeCode == .invalid ? 1006 : task.closeCode.rawValue, reason: task.closeReason.map { String(decoding: $0, as: UTF8.self) } ?? "")
      }
      listen(id, task)
    }
  }

  fileprivate func news(_ id: Int, _ news: News) {
    answer(id, json(news), more: true)
  }

  fileprivate func closed(_ id: Int, code: Int, reason: String) {
    guard lock.withLock({ sockets.removeValue(forKey: id) }) != nil else { return }
    if code == 1006 { news(id, News(type: "error")) }
    answer(id, json(News(type: "close", code: code, reason: reason)))
  }

  func sendOnSocket(_ message: Outgoing) {
    let id = message.socket ?? 0
    guard let task = lock.withLock({ sockets[id] }) else { return }
    task.send(.string(message.data ?? "")) { [weak self] error in
      if error != nil { self?.closed(id, code: 1006, reason: "") }
    }
  }

  func closeSocket(_ message: Outgoing) {
    let id = message.socket ?? 0
    let code = message.code ?? 1000
    lock.withLock { sockets[id] }?.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: message.reason.map { Data($0.utf8) })
    closed(id, code: code, reason: message.reason ?? "")
  }
}

/// Tells the core when its WebSocket opens and closes. The task keeps it while the socket runs, so the app's own
/// session, with its delegate, carries sockets as it does fetch.
private final class SocketEvents: NSObject, URLSessionWebSocketDelegate, Sendable {
  let io: IO
  let id: Int

  init(io: IO, id: Int) {
    self.io = io
    self.id = id
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    io.news(id, News(type: "open"))
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    io.closed(id, code: closeCode.rawValue, reason: reason.map { String(decoding: $0, as: UTF8.self) } ?? "")
  }
}
