import Foundation
import Network

private struct ControlRequest: Decodable { let call: String; let args: String?; let model: Int? }
private struct ControlReply: Encodable { var ok = true; var value: String?; var code: String?; var message: String? }

extension Engine {
  /// Dev builds on the simulator and the Mac: answers `tscore state` and `tscore call` on a loopback port. The port comes
  /// from the core's name, so a sandboxed app needs only its incoming-connections entitlement; if it's taken, any port
  /// will do, written to the folder's control file. A sandboxed Mac app needs ENABLE_INCOMING_NETWORK_CONNECTIONS in Debug.
  public func serveControl(at folder: String, fixed: Bool = true) {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: fixed ? NWEndpoint.Port(rawValue: UInt16(47000 + Engine.hash(name) % 2000))! : .any)
    guard let listener = try? NWListener(using: parameters) else { return log.info("tscore state is off: no loopback port") }
    let queue = DispatchQueue(label: "tscore.control")
    listener.stateUpdateHandler = { [weak self, unowned listener] state in
      switch state {
      case .ready:
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? "\(listener.port?.rawValue ?? 0)".write(toFile: "\(folder)/control", atomically: true, encoding: .utf8)
      case .failed(let error):
        listener.cancel()
        if fixed { self?.serveControl(at: folder, fixed: false) } else { self?.log.info("tscore state is off: \(error.localizedDescription, privacy: .public)") }
      default: break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: queue)
      self?.answerControl(connection, Data())
    }
    listener.start(queue: queue)
    control = listener
  }

  /// Reads one JSON line, calls the core with it, and answers with one JSON line.
  private func answerControl(_ connection: NWConnection, _ received: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
      guard let self else { return connection.cancel() }
      var buffer = received
      if let data { buffer.append(data) }
      guard let newline = buffer.firstIndex(of: 10) else {
        if complete || error != nil { connection.cancel() } else { answerControl(connection, buffer) }
        return
      }
      let line = Data(buffer[..<newline])
      Task {
        var out = Data(json(await self.controlReply(line)).utf8)
        out.append(10)
        connection.send(content: out, completion: .contentProcessed { _ in connection.cancel() })
      }
    }
  }

  private func controlReply(_ line: Data) async -> ControlReply {
    do {
      let request = try Engine.decoder.decode(ControlRequest.self, from: line)
      return ControlReply(value: try await call(request.call, request.args ?? "[]", model: request.model ?? 0))
    } catch let failure as CoreError {
      return ControlReply(ok: false, code: failure.code, message: failure.message)
    } catch {
      return ControlReply(ok: false, code: "invalid", message: "send one JSON line, like {\"call\":\"tscore.state\"}")
    }
  }
}
