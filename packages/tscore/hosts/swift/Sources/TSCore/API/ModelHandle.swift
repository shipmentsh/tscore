/// A screen model's place in the core. The model opens when something first reads it, so a SwiftUI view that's
/// made again and dropped doesn't open one, and it's released when the model goes.
@MainActor
public final class ModelHandle {
  private let engine: Engine
  private let name: String
  private let arguments: String
  private var opened = 0
  public var listener: Engine.Listener?

  public init(_ engine: Engine, _ name: String, _ arguments: String) {
    self.engine = engine
    self.name = name
    self.arguments = arguments
  }

  public var id: Int {
    if opened == 0 {
      opened = engine.open(name, arguments)
      if let listener { engine.listen(opened, listener) }
    }
    return opened
  }

  deinit {
    if opened != 0 { engine.release(opened) }
  }
}
