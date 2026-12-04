# TScore

Write your app's logic once in TypeScript. TScore compiles it to machine code for iOS, macOS, Android, Windows and Linux. Each app keeps its own native UI.

## What you get

- **No JavaScript engine.** [scriptc](https://github.com/vercel-labs/scriptc) compiles the core ahead of time to machine code for each platform.
- **The platform's own UI.** It calls a typed API. Swift gets `async` functions and `@Observable` values, Kotlin `suspend` functions and `StateFlow`, C# `Task`s and `INotifyPropertyChanged`, Rust `async fn`s and GObject properties.
- **Off the main thread.** Your logic runs on its own native thread, separate from the UI thread.
- **Fast reloads.** Logic changes refresh in about 30 ms. SwiftUI and Jetpack Compose view changes take about half a second. Neither loses state.
- **Standard web APIs.** `fetch`, `WebSocket`, `setTimeout`, `setInterval` and `crypto.subtle` work as on the web, in your code and its npm packages.
- **Storage built in.** SQLite, key-value, secrets and files, with one API on every platform and the web.

## Start

Needs Node 24 or later. For agents, see [`docs/agents.md`](https://github.com/shipmentsh/tscore/tree/main/packages/tscore/docs/agents.md).

```sh
npm create tscore my-app
```

## Write a core

The core is `core/index.ts`. What it exports, the UI can use.

```ts
import { state } from "tscore";

export type Note = { id: string; title: string };

export const notes = state<Note[]>([], { keep: true });

export async function addNote(title: string) {
  notes.set([...notes.get(), { id: crypto.randomUUID(), title }]);
}
```

## Use it from the UI

The web imports the core. Other languages get a typed API generated from it.

### TypeScript

React, Next.js or any other framework on the web. With Vite, add `tscore()` from `tscore/vite` to its plugins so `keep` saves values there too.

```tsx
import { useValue } from "tscore/react";
import { addNote, notes } from "./core";

export function Notes() {
  const list = useValue(notes);
  return (
    <>
      {list.map((note) => (
        <p key={note.id}>{note.title}</p>
      ))}
      <button onClick={() => addNote("Milk")}>Add</button>
    </>
  );
}
```

### Swift

SwiftUI on iPhone, iPad and Mac.

```swift
struct NotesView: View {
  let core: NotesCore

  var body: some View {
    List(core.notes) { Text($0.title) }
    Button("Add") { Task { try await core.addNote(title: "Milk") } }
  }
}
```

### Kotlin

Jetpack Compose on Android.

```kotlin
@Composable
fun NotesScreen(core: NotesCore) {
  val notes by core.notes.collectAsState()
  val scope = rememberCoroutineScope()

  LazyColumn { items(notes) { Text(it.title) } }
  Button({ scope.launch { core.addNote("Milk") } }) { Text("Add") }
}
```

### C#

WinUI 3 or WPF on Windows.

```csharp
public NotesCore Core { get; } = new NotesCore();

private async void Add(object sender, RoutedEventArgs e) => await Core.AddNoteAsync("Milk");
```

```xml
<ItemsRepeater ItemsSource="{x:Bind Core.Notes, Mode=OneWay}" />
<Button Content="Add" Click="Add" />
```

### Rust

GTK 4 and libadwaita on Linux.

```rust
let core = NotesCore::new();

core.connect_notes_notify(|core| println!("{} notes", core.notes().len()));
core.add_note("Milk").await?;
```

## Store data

`tscore/native` has `sqlite`, `kv`, `secrets` and `files`, with one API on every platform and the web. On the web it needs no setup, and open tabs share one database. A transaction one tab begins holds it until it ends.

```ts
import { sqlite } from "tscore/native";

export const grants = ["sqlite.open app:/data/notes.db"];

export async function addNote(title: string) {
  const db = await sqlite.open("app:/data/notes.db");
  await db.exec("create table if not exists notes (title text)");
  await db.run("insert into notes (title) values (?)", [title]);
}
```

## API

### tscore

| Name                                   | What it does                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `state(initial, options)`              | A value the UI shows. Options: `keep` saves it, `private` hides it, `sample` fills previews. |
| `input(initial)`                       | A value the UI sets, such as a text field.                                                   |
| `derived(() => ...)`                   | A value computed from others.                                                                |
| `events<T>()`                          | One-off happenings the UI listens to.                                                        |
| `action(fn, { calls })`                | Runs repeated calls as `"latest"`, `"queue"` or `"parallel"`.                                |
| `native<T>("name")`                    | An interface the app implements natively, such as Face ID.                                   |
| `background("name", fn)`               | Work the platform runs in the background.                                                    |
| `export const grants`                  | What the core may reach: URLs, databases, secrets and folders.                               |
| `system.active`, `system.online`       | Whether the app is in front and online.                                                      |
| `system.platform`, `system.appVersion` | `ios`, `android`, `web` and so on, and the app's version.                                    |
| `system.locale`, `system.timeZone`     | Language and time zone, such as `en-GB` and `Europe/London`.                                 |
| `scheduler.yield()`                    | Lets waiting calls run during long work.                                                     |
| `/** @int */`                          | A whole `number` outside the web.                                                            |

### tscore/native

| Name                | What it does                                                  |
| ------------------- | ------------------------------------------------------------- |
| `sqlite.open(path)` | A database: `exec`, `run`, `get`, `all`, `onChange`, `close`. |
| `kv`                | Small strings, with AsyncStorage's names.                     |
| `secrets`           | The Keychain or the platform's secret store.                  |
| `files`             | Files at `app:/` paths.                                       |

### tscore/react

| Name              | What it does                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `useValue(value)` | A `state`, `input` or `derived` value in a component, which renders again when it changes. Server rendering shows its first value. |

### tscore/vite

| Name       | What it does                                         |
| ---------- | ---------------------------------------------------- |
| `tscore()` | The Vite plugin that saves `keep` values on the web. |

### tscore/testing

| Name                         | What it does           |
| ---------------------------- | ---------------------- |
| `answerFetch`, `failFetch`   | Fake fetch answers.    |
| `answerNative`, `nextNative` | Fake native answers.   |
| `clock`                      | Time you move by hand. |

## Crypto

`crypto.subtle` runs on each platform's own crypto: CryptoKit on Apple platforms, the JDK's on Android, .NET's on Windows and OpenSSL on Linux. It has SHA-1 and SHA-2, HMAC, AES-GCM, PBKDF2, HKDF, ECDSA and ECDH on P-256 and P-384, Ed25519, X25519, RSASSA-PKCS1-v1_5 and RSA-PSS, with keys in `raw`, `spki`, `pkcs8` and `jwk`. Anything else throws `NotSupportedError`, as Ed25519 does on Windows and Ed25519 and X25519 do before Android 13.

## What compiles

Most TypeScript does, including npm packages such as zod, date-fns and TanStack Query. `eval`, `new Function` and `Proxy` don't. `tscore check` shows each one at its line, in your code and in your packages.

## Platforms

| Platform               | UI                   | Built by                                                      |
| ---------------------- | -------------------- | ------------------------------------------------------------- |
| iPhone, iPad, Mac      | SwiftUI              | `tscore xcode` in a Run Script phase, or `tscore xcframework` |
| Android                | Jetpack Compose      | The Gradle plugin `sh.shipment.tscore`                        |
| Windows, x64 and ARM64 | WinUI 3 or WPF       | Its MSBuild target                                            |
| Linux                  | GTK 4 and libadwaita | `tscore cargo` in `build.rs`                                  |
| Web                    | React, Next.js, any  | Import the core: SQLite and files run in a worker on OPFS     |
| Bun, Workers           | Anything             | Import the core                                               |

## Commands

| Command                     | What it does                                                  |
| --------------------------- | ------------------------------------------------------------- |
| `tscore setup`              | Gets scriptc once per machine, for `tscore check` and builds. |
| `tscore check`              | Shows what won't compile.                                     |
| `tscore build --target <t>` | Compiles the core for a platform.                             |
| `tscore dev`                | Runs the core for the debug apps.                             |
| `tscore state`              | Shows what the running app's core holds.                      |
| `tscore call <fn>`          | Calls the running app's core.                                 |
| `tscore --help`             | Lists every command and flag.                                 |

## Develop

`tscore dev` runs the core in Node, and a save reaches the debug app in about 30 ms without losing its state. Press `i`, `m` or `a` to open it on iOS, macOS or Android.

- **SwiftUI** loads changed views and functions into the running app in about half a second, keeping `@State`.
- **Jetpack Compose** loads changed functions in about half a second, keeping `remember` values.
- **WinUI and GTK** reload the core.

Previews in Xcode and Android Studio use `NotesCore.preview()`, which shows each state's `sample`.

## Debug

- Errors from the core arrive as a typed `CoreError` whose stack names the `.ts` line.
- `tscore dev --inspect` opens Node's debugger for each app's core, at `chrome://inspect` or in your editor.
- LLDB stops at breakpoints on `.ts` lines in the compiled core.
- `tscore state` and `tscore call` reach only debug builds of this project, which carry the token in `.tscore/control-token`.

## License

Apache-2.0. [create-tscore](https://github.com/shipmentsh/tscore/tree/main/packages/create-tscore) and the [starter](https://github.com/shipmentsh/tscore/tree/main/starters) are MIT.
