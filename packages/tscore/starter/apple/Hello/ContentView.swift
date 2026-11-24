import SwiftUI

struct ContentView: View {
  @Environment(HelloCore.self) private var core
  @State private var name = ""
  @State private var greeting: Greeting?
  @State private var token = ""
  @State private var savedToken: String?
  @State private var text = ""
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Form {
        Section("Greet") {
          TextField("Name", text: $name)
            .onSubmit { run { greeting = try await core.greet(name: name) } }
          Button("Greet") { run { greeting = try await core.greet(name: name) } }
          if let greeting {
            LabeledContent(greeting.text, value: "HTTP \(Int(greeting.status)), \(Int(greeting.tookMs)) ms")
          }
        }
        Section("SQLite") {
          if let launches = core.launches {
            LabeledContent("Launches", value: "\(Int(launches.count))")
            LabeledContent("First", value: Date(timeIntervalSince1970: launches.first / 1000).formatted(date: .abbreviated, time: .standard))
          }
        }
        Section("Keychain") {
          LabeledContent("Saved token", value: savedToken ?? "none")
          TextField("New token", text: $token)
          Button("Save token") { run { try await saveToken() } }
        }
        Section("WebSocket") {
          LabeledContent("Server", value: core.connected ? "connected" : "not connected")
          if core.connected {
            TextField("Say something", text: $text)
              .onSubmit { run { try await say() } }
          } else {
            Button("Connect") { run { try await core.connect(url: "ws://localhost:3600") } }
          }
          ForEach(core.messages) { message in
            Text(message.text)
          }
        }
        if let failure {
          Section("Error") {
            Text(failure).font(.footnote.monospaced()).foregroundStyle(.red)
          }
        }
        Section {
          Button("Throw in TypeScript", role: .destructive) { run { try await core.fail() } }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Hello")
      .task { await attempt { savedToken = try await core.token() } }
    }
  }

  private func saveToken() async throws {
    try await core.saveToken(token: token)
    savedToken = try await core.token()
    token = ""
  }

  private func say() async throws {
    try await core.say(text: text)
    text = ""
  }

  private func run(_ work: @escaping () async throws -> Void) {
    Task { await attempt(work) }
  }

  private func attempt(_ work: () async throws -> Void) async {
    do {
      try await work()
      failure = nil
    } catch {
      failure = String(describing: error)
    }
  }
}

#Preview {
  ContentView()
    .environment(HelloCore.preview())
}
