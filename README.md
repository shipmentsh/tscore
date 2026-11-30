# TScore

Write your app's logic once in TypeScript. TScore compiles it to machine code for iOS, macOS, Android, Windows and Linux. Each app keeps its own native UI.

## What you get

- **No JavaScript engine.** [scriptc](https://github.com/vercel-labs/scriptc) compiles the core ahead of time to machine code for each platform.
- **The platform's own UI.** It calls a typed API. Swift gets `async` functions and `@Observable` values, Kotlin `suspend` functions and `StateFlow`, C# `Task`s and `INotifyPropertyChanged`, Rust `async fn`s and GObject properties.
- **Off the main thread.** Your logic runs on its own native thread, separate from the UI thread.
- **Standard web APIs.** `fetch`, `WebSocket` and timers work as on the web, in your code and its npm packages.
- **Fast reloads.** Logic changes refresh in about 30 ms. SwiftUI and Jetpack Compose view changes take about half a second. Neither loses state.

## Start

Needs Node 24 or later. For agents, see [`docs/agents.md`](https://github.com/app-foundation/tscore/tree/main/packages/tscore/docs/agents.md).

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

React, Next.js or any other framework on the web.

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

## API

| Function                                       | What it does                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `state(initial, { keep?, private?, sample? })` | A value the UI shows. `keep` saves it between launches, `sample` is what previews show.     |
| `input(initial)`                               | A value the UI sets, such as a text field.                                                  |
| `derived(() => ...)`                           | A value computed from others.                                                               |
| `events<T>()`                                  | One-off happenings the UI listens to.                                                       |
| `action(fn, { calls })`                        | How repeated calls behave: `"latest"`, `"queue"` or `"parallel"`. The UI sees their status. |
| `native<T>("name")`                            | Something the app does natively, such as Face ID.                                           |
| `background("name", fn)`                       | Work the platform runs in the background.                                                   |
| `export const grants`                          | What the core may reach, such as `net.fetch https://api.example.com`.                       |
| `system.active`, `system.online`               | Whether the app is in the foreground and online.                                            |
| `scheduler.yield()`                            | Lets waiting calls run during long work.                                                    |
| `/** @int */`                                  | A whole number. Other numbers are decimals outside the web.                                 |
| `tscore/native`                                | `sqlite`, `secrets` and `kv`.                                                               |
| `tscore/testing`                               | Fake fetches, natives and clocks for tests.                                                 |

## What compiles

Most TypeScript does, including npm packages such as zod, date-fns and TanStack Query. `eval`, `new Function` and `Proxy` don't. `tscore check` shows each one at its line, in your code and in your packages.

## Platforms

| Platform                | UI                   | Built by                                                      |
| ----------------------- | -------------------- | ------------------------------------------------------------- |
| iPhone, iPad, Mac       | SwiftUI              | `tscore xcode` in a Run Script phase, or `tscore xcframework` |
| Android                 | Jetpack Compose      | The Gradle plugin `app.foundation.tscore`                     |
| Windows                 | WinUI 3 or WPF       | Its MSBuild target                                            |
| Linux                   | GTK 4 and libadwaita | `tscore cargo` in `build.rs`                                  |
| Web, Node, Bun, Workers | Anything             | Import the core                                               |

## Commands

| Command                     | What it does                                         |
| --------------------------- | ---------------------------------------------------- |
| `tscore setup`              | Builds scriptc once per machine, for release builds. |
| `tscore check`              | Shows what won't compile.                            |
| `tscore build --target <t>` | Compiles the core for a platform.                    |
| `tscore dev`                | Runs the core for the debug apps.                    |
| `tscore state`              | Shows what the running app's core holds.             |
| `tscore call <fn>`          | Calls the running app's core.                        |

`tscore --help` lists every flag.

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

## License

Apache-2.0. [create-tscore](https://github.com/app-foundation/tscore/tree/main/packages/create-tscore) and the [starter](https://github.com/app-foundation/tscore/tree/main/starters) are MIT.
