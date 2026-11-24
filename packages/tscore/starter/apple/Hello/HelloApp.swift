import SwiftUI

@main
struct HelloApp: App {
  @State private var core = HelloCore()

  var body: some Scene {
    WindowGroup {
      ContentView()
        .environment(core)
    }
  }
}
