public typealias CoreSend = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int) -> Void
public typealias CorePanicSink = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int, UInt64) -> Void

/// A compiled core's C functions. The generated Swift fills it in; apps don't.
public struct CoreLibrary: Sendable {
  let initialize: @Sendable () -> Void
  let drain: @Sendable () -> Void
  let receive: @Sendable (UnsafePointer<UInt8>?, Int) -> Void
  let setSend: @Sendable (CoreSend, UnsafeMutableRawPointer?) -> Int32
  let setPanicSink: @Sendable (CorePanicSink, UnsafeMutableRawPointer?) -> Void

  public init(
    initialize: @escaping @Sendable () -> Void,
    drain: @escaping @Sendable () -> Void,
    receive: @escaping @Sendable (UnsafePointer<UInt8>?, Int) -> Void,
    setSend: @escaping @Sendable (CoreSend, UnsafeMutableRawPointer?) -> Int32,
    setPanicSink: @escaping @Sendable (CorePanicSink, UnsafeMutableRawPointer?) -> Void
  ) {
    self.initialize = initialize
    self.drain = drain
    self.receive = receive
    self.setSend = setSend
    self.setPanicSink = setPanicSink
  }
}
