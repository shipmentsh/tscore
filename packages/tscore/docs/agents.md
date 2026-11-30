# TScore for agents

The full reference behind the README, for agents that write an app on TScore. Read the README first for the overview.

## Rules

- The core is `core/index.ts` and what it imports. Its exports are the API the native apps get.
- Never edit generated code. Xcode writes the Swift API into `apple/Generated`, Gradle the Kotlin API into the module's build folder, MSBuild the C# API into `obj/`, and `build.rs` the Rust API into `OUT_DIR`. Each regenerates on build.
- After changing the core, run `npx tscore check`. Fix every problem it shows; each has an id and a `.ts` line. `--json` prints them and the API.
- Every network request, database and secret needs a grant (see below), or the host refuses it.
- Numbers are `Double` outside the web unless marked `/** @int */`.
- Tests are `core/*.test.ts`, run with `npm test` (Vitest).

## Core API

From `tscore`:

| Export                                       | Notes                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state(initial, { keep, private, sample })`  | A value the UI observes, read with `.get()` and changed with `.set()`. `keep` saves it natively, so the first screen draws it before the core is ready. `private` hides it from `tscore state`. `sample` is the value previews show. |
| `input(initial, { sample })`                 | A value the UI sets, such as a text field. The UI's echoes never move the cursor.                                                                                          |
| `derived(() => ..., { sample })`             | Recomputed when the values it read change. A derived that throws keeps its last value.                                                                                     |
| `events<T>()`                                | `emit` in the core. The UI gets a stream of each event sent after it starts listening.                                                                                     |
| `action(fn, { calls, replay })`              | Wraps an exported function. `calls`: `"latest"` (the default) cancels the call before, `"queue"` runs one at a time, `"parallel"` runs all. `replay` calls it again with its last arguments after a dev reload, for calls the app makes once, such as opening a connection. |
| `native<T>("name")`                          | An interface the app implements natively. Methods returning `Promise` are calls, `void` are notices, `Stream<T>` are streams.                                             |
| `background("name", fn)`                     | Work the app runs from `BGTaskScheduler` or `WorkManager` through `runBackground(name, within)`.                                                                           |
| `system.active`, `system.online`             | States the host sets: whether the app is in the foreground, and whether the device has a network.                                                                         |
| `scheduler.yield()`                          | Lets waiting calls run between the steps of long work.                                                                                                                      |
| `CoreError`                                  | What a failed call throws, with a `code` such as `refused`, `cancelled`, `offline` or `timeout`.                                                                           |
| `export const budgets = { fn: ms }`          | How long one turn of a function may take, up to 10 s, before the host logs a warning. Others get 100 ms. Split longer work with `scheduler.yield()`.                       |

From `tscore/native`: `sqlite.open(path)` with `exec`, `run`, `get`, `all` and `close`; `secrets` with `get`, `set` and `delete` (Keychain, Keystore, Credential Locker, Secret Service); and `kv` with the same three.

A function exported that returns an object of states, inputs, events and functions is a screen model: the UI opens one per screen, and it's released with the screen.

### Grants

```ts
export const grants = [
  "net.fetch https://api.example.com",
  "net.websocket wss://api.example.com/live",
  "sqlite.open app:/data/app.db",
  "secret.keep token",
  "net.fetch http://localhost:3000", // development
];
```

A URL grant allows that URL and the paths under it. Grants marked `// development` are left out of release builds.

### Types

Values that cross to the UI are strings, numbers, booleans, arrays, `Record<string, T>`, object types and unions. Object types become structs, data classes or records; string literal unions become enums; unions of object types with a string `type` field become tagged unions, each case with its own `type`. `T | undefined` is optional. Other types, such as `any`, fail `tscore check` with `surface-type`.

## Generated API

The core's class is named from `package.json`'s `name`: `notes` is `NotesCore`, `my-app` is `MyAppCore`.

| In the core                | Swift                                | Kotlin                              | C#                                   | Rust                                   |
| -------------------------- | ------------------------------------ | ----------------------------------- | ------------------------------------ | -------------------------------------- |
| `state` / `derived` `notes` | `core.notes` (`@Observable`)         | `core.notes: StateFlow`             | `core.Notes` (`INotifyPropertyChanged`) | `core.notes()`, `connect_notes_notify` |
| `input` `search`           | `core.search` (settable)             | `core.search.value` (settable)      | `core.Search` (settable)             | `set_search`                           |
| `events` `added`           | `for await x in core.added`          | `core.added: SharedFlow`            | `await foreach (var x in core.Added)` | `core.added().recv().await`            |
| `addNote(title)`           | `try await core.addNote(title:)`     | `core.addNote(title)` (suspend)     | `await core.AddNoteAsync(title)`     | `core.add_note(title).await`           |
| its status                 | `core.addNote.pending`, `.failure`   | `core.addNote.pending`, `.failure`  | `core.AddNoteStatus.Pending`, `.Failure` | `core.add_note_status()`               |
| screen model `searchScreen()` | `core.searchScreen()` → `SearchScreenModel` | `core.searchScreen()`         | `core.SearchScreen()`                | `core.search_screen()`                 |
| `native<Device>("device")` | `NotesCore(device:)` takes a `Device` protocol | `NotesCore(context, device)` takes a `Device` interface | `new NotesCore(device)` takes an `IDevice` | `NotesCore::new(device)` takes a `Device` trait |
| a `Stream<T>` native       | `AsyncThrowingStream`                | `Flow`                              | `IAsyncEnumerable`                   | `async_channel::Receiver`              |
| previews                   | `NotesCore.preview()`                | `NotesCore.preview()`               |                                      |                                        |

Swift calls are `async throws`, Kotlin's and C#'s throw `CoreError`, and Rust's return `Result<_, CoreError>`. A call replaced by a newer `"latest"` one fails as `cancelled`, and isn't a failure in its status.

## Testing

From `tscore/testing`, in Vitest:

- `clock.run(promise)` settles timers until the promise is done; `clock.advance("5s")` and `clock.settle()` move time.
- `answerFetch(prefix, response)`, `failFetch(prefix, code)` and `fetchCount(prefix)` stand in for the network.
- `answerNative("device.unlock", answer)`, `waiting()` and `nextNative(name)` answer native calls.
- `setActive(false)` and `setOnline(false)` change `system`. `expectNoFailures()` fails if the core met a failure the test didn't arrange, such as a refused request. Call `reset()` in `beforeEach`.

## What compiles

Most TypeScript, `any` and `unknown` included, as values checked when they're used. Not `Proxy` traps, `eval` or `new Function`, and not a few forms scriptc can't compile yet. `crypto.subtle` doesn't work yet. `tscore check` shows each one at its line with what to write instead, in the core and its packages.

npm packages compile in their browser builds, with `process` and `setImmediate` as browser bundlers give them. `process.env.NODE_ENV` is `development` in dev builds and `production` in release ones. Of 34 popular packages tried, 21 compile: zod, valibot, date-fns, dayjs, remeda, lodash-es, nanoid, uuid, semver, ms, dequal, mitt, eventemitter3, fuse.js, qs, marked, markdown-it, decimal.js, rxjs, @tanstack/query-core and lru-cache. Some hold forms that throw when reached; `tscore check` warns at each.

## Develop

`tscore dev` runs the core in Node, and debug apps connect to it. On save, the core starts again with its states, its open screen models and their inputs, and the calls marked `replay`, in about 30 ms. Each save is also type-checked, tested and compiled in the background. A turn that runs past 10 s is stopped and the core started again.

- `i`, `m` and `a` (or `--ios`, `--mac`, `--android`) build and open the app. `--scheme` and `--variant` pick an Xcode scheme and an Android variant.
- SwiftUI saves that change view bodies, functions or computed properties swap into the running app, keeping `@State`; others rebuild it. Jetpack Compose saves that change functions swap, keeping `remember` values unless a function's composable calls changed; changes to classes, resources, the manifest or Gradle rebuild it.
- An iPhone or iPad run from Xcode while plugged in uses the Mac's core, and its `localhost` is the Mac's.
- `--native <target>` reloads the compiled core instead. `--core` runs it with no app: JSON calls in, JSON lines out. `--inspect` opens Node's debugger on port 9229 and up.

## Debug

- `tscore state [name]` shows what the running debug app's core holds; `tscore call <fn> [args]` calls it, with `args` as a JSON array. Add `--android` for an Android device.
- `CoreError`'s stack names the `.ts` line, and LLDB stops at breakpoints on `.ts` lines in the compiled core.
- `tscore --help` lists every command and flag.
