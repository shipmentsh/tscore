/// An input's place in the echo rule: the core's echoes are already on screen, and its own changes wait until every edit is acknowledged.
public struct InputSync: Sendable {
  private var sent = 0
  private var acknowledged = 0

  public init() {}

  public mutating func send(_ seq: Int) {
    sent = seq
  }

  /// Whether a value from the core should replace the local one.
  public mutating func accepts(echo: Int) -> Bool {
    if echo > 0 {
      acknowledged = max(acknowledged, echo)
      return false
    }
    return acknowledged >= sent
  }
}
