import SwiftUI

struct ContentView: View {
  @Environment(HelloCore.self) private var core
  @State private var title = ""

  var body: some View {
    NavigationStack {
      List {
        TextField("New note", text: $title)
          .onSubmit(add)
        ForEach(core.notes) { note in
          Text(note.title)
        }
      }
      .navigationTitle("Notes")
    }
  }

  private func add() {
    Task {
      do {
        try await core.addNote(title: title)
        title = ""
      } catch {}
    }
  }
}

#Preview {
  ContentView()
    .environment(HelloCore.preview())
}
