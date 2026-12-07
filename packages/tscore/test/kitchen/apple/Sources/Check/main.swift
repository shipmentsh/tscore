import AppKit
import Foundation
import Kitchen
import TSCore

struct FakeDevice: Device {
  func unlock(reason: String) async throws -> Bool {
    try await Task.sleep(for: .milliseconds(reason == "slow" ? 300 : 10))
    return true
  }
  func vibrate(ms: Double) { print("vibrate \(ms)") }
  func places() -> AsyncThrowingStream<Place, any Error> {
    AsyncThrowingStream { c in
      c.yield(Place(lat: 1, lon: 2))
      c.yield(Place(lat: 3, lon: 4))
      c.finish()
    }
  }
}

@MainActor func until(_ what: String, _ ok: () -> Bool) async {
  for _ in 0..<300 {
    if ok() { return print("ok: \(what)") }
    try? await Task.sleep(for: .milliseconds(10))
  }
  print("FAILED: \(what)")
  exit(1)
}

@main struct Check {
  @MainActor static func main() async throws {
    let storage = URL(fileURLWithPath: CommandLine.arguments[1])
    let core = KitchenCore(device: FakeDevice(), handlers: Handlers(storage: storage))
    print("kept at start: \(core.notes.count)")
    if CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "again" { return }
    try await core.open(name: "kitchen")
    let note = try await core.addNote(title: "Milk")
    await until("addNote returns and count follows") { note.title == "Milk" && core.count == 1 }
    await until("pending is back to false") { !core.addNote.pending }

    var screen: NotesScreenModel? = core.notesScreen(filter: .all)
    await until("a model opens on first read and gets its values") { screen!.view != nil && screen!.chosen == .all }
    screen!.text = "zzz"
    await until("an input changes at once and derived values follow") { screen!.text == "zzz" && screen!.canClear && screen!.view == .empty(searching: true) }
    for letter in "abcdef" { screen!.text += String(letter) }
    await until("fast typing isn't overwritten by echoes") { screen!.text == "zzzabcdef" }
    let events = Task { @MainActor in for await text in screen!.cleared { return text }; return "" }
    try await Task.sleep(for: .milliseconds(20))
    try await screen!.clear()
    await until("a model action runs and its event arrives") { screen!.text == "" }
    print("cleared: \(await events.value)")
    screen!.text = "Mi"
    await until("a list view") { if case .list(let rows, _) = screen!.view { rows.count == 1 } else { false } }
    screen = nil

    async let slow = core.unlock(reason: "slow")
    try await Task.sleep(for: .milliseconds(50))
    let fast = try await core.unlock(reason: "fast")
    do {
      _ = try await slow
      print("FAILED: the older latest call should fail")
      exit(1)
    } catch let error as CoreError {
      print("ok: older latest call failed as \(error.code); newer answered \(fast); failure stays \(String(describing: core.unlock.failure))")
    }

    let cancelled = Task { try await core.unlock(reason: "slow") }
    try await Task.sleep(for: .milliseconds(20))
    cancelled.cancel()
    do {
      _ = try await cancelled.value
      print("FAILED: a cancelled call should fail")
      exit(1)
    } catch let error as CoreError {
      print("ok: a cancelled task's call fails at once as \(error.code)")
    }

    try await core.watchPlaces()
    try await Task.sleep(for: .milliseconds(100))
    let place = try await core.where()
    print(place == Place(lat: 3, lon: 4) ? "ok: stream's last place \(place!)" : "FAILED: place \(String(describing: place))")
    for url in ["https://example.com/api/../admin", "https://example.com/api/%2E%2E/admin", "https://example.com/apix"] {
      let code = try await core.reach(url: url)
      if code != "refused" { print("FAILED: \(url) ended as \(code)"); exit(1) }
    }
    print("ok: grants refuse URLs outside them")
    let cached = try await core.cached()
    if cached != "1 1 2 retried 7 collected" { print("FAILED: TanStack Query answered \(cached)"); exit(1) }
    print("ok: TanStack Query caches, invalidates, retries, observes and collects")
    let stored = try await core.storage()
    if stored != #"a b,theme/dark,é% | {"a b":"2","missing":null} | null | 0 | 0.1.254.255 2 4 | 255.216.0.128 | hello again | a,note.txt | null | note.txt | 0 | refused"# { print("FAILED: storage answered \(stored)"); exit(1) }
    print("ok: kv keys, blobs and files")
    let crypto = try await core.cryptography()
    if crypto != "sha ok ok ok ok | hmac ok true false 128 | gcm ok hello OperationError | pbkdf2 ok | hkdf ok AES-GCM | ecdsa true true false true ok ok | ecdh ok ok true | ed25519 ok true true ok | x25519 ok | rsa ok true true true | jose ok true true" { print("FAILED: crypto.subtle answered \(crypto)"); exit(1) }
    print("ok: crypto.subtle matches the known answers")
    let platform = try await core.platform()
    if platform != "macos told" { print("FAILED: platform answered \(platform)"); exit(1) }
    print("ok: the core heard the platform, locale and time zone")

    try await core.runBackground("sync", within: .seconds(2))
    await until("a background task ran") { core.notes.last?.title == "from the background" }
    await until("the core heard the network") { core.online }

    let preview = NotesScreenModel.preview()
    await until("a preview shows its samples") { if case .list(let rows, 1) = preview.view { preview.text == "Mi" && rows.first?.title == "Milk" } else { false } }
    do {
      try await preview.clear()
      print("FAILED: a preview's action should do nothing")
      exit(1)
    } catch let error as CoreError {
      print("ok: a preview's action fails as \(error.code) and shows no failure: \(preview.clear.failure == nil)")
    }
    let corePreview = KitchenCore.preview(online: true)
    await until("a core preview takes values and samples") { corePreview.online && corePreview.notes.first?.title == "Milk" }
    print("done")
    fflush(stdout)
    if CommandLine.arguments.last == "linger" { try await Task.sleep(for: .seconds(20)) }
    NotificationCenter.default.post(name: NSApplication.willTerminateNotification, object: nil)
  }
}
