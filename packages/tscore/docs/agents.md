# TScore for agents

The full reference behind the README, for agents that write an app with TScore. Read the README first for the overview: `node_modules/tscore/README.md`, also at https://tscore.dev/docs.md.

## Rules

- The core is `core/index.ts` and what it imports. Its exports are the API the native apps get.
- Never edit generated code. Xcode writes the Swift API into `apple/Generated`, Gradle the Kotlin API into the module's build folder, MSBuild the C# API into `obj/`, and `build.rs` the Rust API into `OUT_DIR`. Each regenerates on build.
- After changing the core, run `npx tscore check`, which gets the compiler the first time. Fix every problem it shows at its `.ts` line, with the fix under it when there is one. It shows the API's problems and what scriptc can't compile in one run. `--json` prints them with an id each, and the API when there are none.
- After changing an app, build it (see Build each app below). To try the core's behavior with no app, use `npx tscore dev --core` (see Develop).
- Every network request, database and secret needs a grant (see below), or the host refuses it.
- Numbers are `Double` outside the web unless marked `/** @int */`.
- Tests are `core/*.test.ts`, run with `npm test` (Vitest).

## Core API

From `tscore`:

| Export                                       | Notes                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state(initial, { keep, private, sample })`  | A value the UI observes, read with `.get()` and changed with `.set()`. `keep` saves it natively, so the first screen draws it before the core is ready. `private` hides it from `tscore state`. `sample` is the value previews show, a literal or a const made of one. When `initial` is such a literal, the app starts with it before the core sends its first value, and previews show it when there's no `sample`. |
| `input(initial, { sample })`                 | A value the UI sets, such as a text field. The UI's echoes never move the cursor.                                                                                          |
| `derived(() => ..., { sample })`             | Recomputed once per change, after the values it reads. A derived that throws keeps its last value.                                                                                     |
| `events<T>()`                                | `emit` in the core. The UI gets a stream of each event sent after it starts listening.                                                                                     |
| `action(fn, { calls, replay })`              | Wraps an exported function. `calls`: `"latest"` (the default) cancels the call before, `"queue"` runs one at a time, `"parallel"` runs all. `replay` calls it again with its last arguments after a dev reload, for calls the app makes once, such as opening a connection. An exported function not wrapped in `action` runs every call in parallel. |
| `native<T>("name")`                          | An interface the app implements natively. Methods returning `Promise` are calls, `void` are notices, `Stream<T>` are streams.                                             |
| `background("name", fn)`                     | Work the app runs from `BGTaskScheduler` or `WorkManager` through `runBackground(name, within)`.                                                                           |
| `system.active`, `system.online`             | States the host sets: whether the app is in the foreground, and whether the device has a network. On Windows and Linux the app tells it with `SetActive` or `set_active` from its window's visibility, as the starters do. |
| `system.platform`, `appVersion`, `locale`, `timeZone` | Set by the host as the core starts: `ios`, `android`, `web` and so on; the app's version (on the web, `VITE_APP_VERSION` from the web app's Vite config); a BCP 47 locale; an IANA time zone.                                      |
| `scheduler.yield()`                          | Lets waiting calls run between the steps of long work.                                                                                                                      |
| `CoreError`                                  | What a failed call throws, with a `code` such as `refused`, `cancelled`, `offline` or `timeout`.                                                                           |
| `export const budgets = { fn: ms }`          | How long one turn of a function may take, up to 10 s, before the host logs a warning. Others get 100 ms. Split longer work with `scheduler.yield()`.                       |

From `tscore/native`, each on every platform, the web included:

- `await sqlite.open(path)` gives a database with `exec(sql)`, `run(sql, params)` (`{ changes, lastInsertRowid }`), `get(sql, params)` (a row or `null`), `all(sql, params)` (rows) and `close()`, all async. `params` is a list for the `?`s. Values are strings, numbers, `null` and `Uint8Array` blobs; rows are `Record<string, SqlValue>`, so cast them to your type. `db.onChange(listener)` runs the listener once per turn after writes to that database, the core's own and, on the web, other tabs', and returns a function that stops it: read again there, so every write updates the state that shows it.
- `kv`, small strings with AsyncStorage's names: `getItem`, `setItem`, `removeItem`, `getMany`, `setMany`, `removeMany`, `getAllKeys`, `clear`.
- `secrets` with `get`, `set` and `delete` (Keychain, Keystore, Credential Locker, Secret Service; on the web, encrypted under a key the page can't read out). On Linux with no Secret Service running, such as GNOME Keyring or KWallet, each call fails saying so.
- `files` with `read` (`Uint8Array`), `readText`, `write`, `list` and `delete`, at `app:/` paths. A path's names can't hold `\`, `:` or NUL, on every platform.

`fetch` sends and reads bytes too: a `Uint8Array` body, and `response.bytes()` or `arrayBuffer()`.

A function exported that returns an object of states, inputs, events and functions is a screen model: the UI opens one per screen, and it's released with the screen. Its derived values stop then; `onCleanup(stop)` from `tscore`, called while it opens, stops anything else it started, such as a watch. Give a derived list a named type, `derived<Note[]>(...)`, as the native APIs need a name for each type.

### Grants

```ts
export const grants = [
  "net.fetch https://api.example.com",
  "net.websocket wss://api.example.com/live",
  "sqlite.open app:/data/app.db",
  "secret.keep token",
  "files.keep app:/photos",
  "net.fetch http://localhost:3000", // development
];
```

Each grant is a plain string literal, as the build reads them without running the core. A URL grant allows that URL and the paths under it. Grants marked `// development` are left out of release builds.

### Types

Values that cross to the UI are strings, numbers, booleans, arrays, `Record<string, T>`, object types and unions. Object types become structs, data classes or records; string literal unions become enums; unions of object types with a string `type` field become tagged unions, each case with its own `type`. `T | undefined` is optional. Other types, such as `any`, fail `tscore check` with `surface-type`.

## Generated API

The core's class is named from `package.json`'s `name`: `notes` is `NotesCore`, `my-app` is `MyAppCore`. `npx tscore api swift` (or `kotlin`, `csharp`, `rust`) prints the API in that language on any system, so read it for the exact names before writing UI code, even for an app this machine can't build.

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

A screen model's functions and inputs are on the model: `screen.add(title:)`, `screen.search`, with `screen.add.pending`. In SwiftUI, a parent makes it and the view keeps it, `NotesView(screen: core.notesScreen())` with `@State var screen: NotesScreenModel`: it opens when first read and is released when dropped, so a view made again opens nothing. Kotlin's and C#'s close and dispose, and Rust's drop, release it. Previews use `NotesScreenModel.preview()`, filled with its samples.

Swift calls are `async throws`, Kotlin's and C#'s throw `CoreError`, and Rust's return `Result<_, CoreError>`. A call replaced by a newer `"latest"` one fails as `cancelled`, and isn't a failure in its status. Since a failure also shows in the status, a button's call can ignore it, as in Swift's `Task { try? await core.addNote(title: title) }`, and the view show `core.addNote.failure`.

## Web

A page imports the core and reads it with `useValue` from `tscore/react`, in `"use client"` components; it calls the core's functions directly, and opens a screen model with `useModel(searchScreen, text)`, released when the component goes or its arguments change. `tscore/native` works there too: `kv` and `secrets` in IndexedDB, SQLite (sqlite-wasm, bundled in tscore, on OPFS) and `files` in a worker that one tab owns and the others share; a transaction one tab begins holds its database until it ends, or until the tab closes, which rolls it back. `keep` saves values in `localStorage` once `tscore()` from `tscore/vite` is in the app's Vite plugins. Grants aren't checked on the web, where anything on the page can reach the same storage, and `fetch` needs CORS from the server it calls. During server rendering, storage waits for the browser, so the page renders each value's initial value. `secrets` are encrypted at rest but readable by any script on the page: keep sign-in in an HttpOnly cookie on the web.

## Testing

From `tscore/testing`, in Vitest:

- `clock.run(promise)` settles timers until the promise is done; `clock.advance("5s")` and `clock.settle()` move time.
- `answerFetch(prefix, response)`, `failFetch(prefix, code)` and `fetchCount(prefix)` stand in for the network.
- `answerNative("device.unlock", answer)`, `waiting()` and `nextNative(name)` answer native calls.
- `openModel(notesScreen, ...args)` opens a screen model as a screen does, so `onCleanup` works; `release(model)` closes it, and `reset()` releases the rest. Calling `notesScreen()` directly throws at `onCleanup`.
- `setActive(false)` and `setOnline(false)` change `system`. `expectNoFailures()` fails if the core met a failure the test didn't arrange, such as a refused request. Call `reset()` in `beforeEach`. It doesn't put states or storage back, so do that there too, such as `notes.set([])` and `DELETE FROM notes`: storage is in memory and lasts for the test file. It starts random values from the same seed, so ids repeat from one test to the next.

## What compiles

Most TypeScript, `any` and `unknown` included, as values checked when they're used. Not `eval` or `new Function`, nor `Proxy` handlers with typed traps (declare each trap's parameters and result `any`), and not a few forms scriptc can't compile yet. `crypto.subtle` runs on the platform's own crypto, with SHA-1 and SHA-2, HMAC, AES-GCM, PBKDF2, HKDF, ECDSA and ECDH on P-256 and P-384, Ed25519, X25519, RSASSA-PKCS1-v1_5 and RSA-PSS, and keys in `raw`, `spki`, `pkcs8` and `jwk`; anything else throws `NotSupportedError`, as Ed25519 and X25519 do on Windows, Ed25519 does on Androids without it, such as Android 14, X25519 does before Android 13, and RSA-PSS does with a salt length other than the hash's on Apple platforms and Windows. `tscore check` shows each one at its line with what to write instead, in the core and its packages.

npm packages compile in their browser builds, with `process` and `setImmediate` as browser bundlers give them. `process.env.NODE_ENV` is `development` in dev builds and `production` in release ones. Of 34 popular packages tried, 21 compile: zod, valibot, date-fns, dayjs, remeda, lodash-es, nanoid, uuid, semver, ms, dequal, mitt, eventemitter3, fuse.js, qs, marked, markdown-it, decimal.js, rxjs, @tanstack/query-core and lru-cache. jose signs and verifies JWTs when imported by path (`jose/jwt/sign`, `jose/jwt/verify`, `jose/key/generate/keypair`): its main entry reaches JWE compression through `globalThis`, which a core can't, and its `importJWK` throws, as scriptc doesn't compile `delete` yet. Some hold forms that throw when reached; `tscore check` warns at each.

## Develop

`tscore dev` runs the core in Node, and debug apps connect to it. On save, the core starts again with its states, its open screen models and their inputs, and the calls marked `replay`, in about 30 ms. Each save is also type-checked, tested and compiled in the background. A turn that runs past 10 s is stopped and the core started again.

- `i`, `m` and `a` (or `--ios`, `--mac`, `--android`) build and open the app. `--scheme` and `--variant` pick an Xcode scheme and an Android variant.
- `b` (or `--both`) opens the iPhone app, or else the Mac app, beside the Android app, on one core: both show the same values, the first app answers storage and native calls, and each app follows the screens the other opens and closes. An app follows once it passes a handler to `core.followScreens`, which gets each screen model's name, its arguments (`screen.argument(0, as: String.self)` in Swift, `screen.argument(0, String.serializer())` in Kotlin) and whether it opened, and goes there in its own navigation.
- When the Android SDK, the emulator or an emulator to start is missing, opening the Android app installs them, after you accept the SDK's licenses in the terminal. When there's no iPhone simulator, opening the iPhone app makes one, downloading iOS first if Xcode has none.
- SwiftUI saves that change view bodies, functions or computed properties swap into the running app, keeping `@State`; others rebuild it. Jetpack Compose saves that change functions swap, keeping `remember` values unless a function's composable calls changed; changes to classes, resources, the manifest or Gradle rebuild it.
- An iPhone or iPad run from Xcode while plugged in uses the Mac's core, and its `localhost` is the Mac's.
- `--native <target>` reloads the compiled core instead. `--inspect` opens Node's debugger on port 9229 and up.

### `tscore dev --core`

Runs the core in Node with no app, to try what it does from a terminal or a script, screen models included. It reads one JSON object per line and does each in order, waiting for a call's reply before the next line:

| Line in | Does |
| ------- | ---- |
| `{"call":"addNote","args":["Oat milk"]}` | Calls a function; `args` is optional. Add `"model":1` to call a screen model's function, and `"wait":false` to go on to the next line before it replies |
| `{"input":"search","value":"oat"}` | Sets an input, as a text field does; add `"model":1` for a screen model's |
| `{"open":"searchScreen","args":["all"]}` | Opens a screen model, as a screen appearing does |
| `{"release":1}` | Releases screen model 1, as a screen closing does |
| `{"system":{"online":false}}` | Sets `system.online` or `system.active` |
| `{"call":"tscore.state"}` | Replies with everything the core holds, as `tscore state` shows it |

Each line out is one JSON object:

| Line out | When |
| -------- | ---- |
| `{"state":"notes","value":[]}` | A value changed, and once with each value as the core starts. A screen model's have `"model":1` |
| `{"ready":"HelloCore","functions":["addNote(title)"],"models":["searchScreen(filter)"]}` | The core started and takes lines |
| `{"opened":"searchScreen","model":1}` | A screen model opened, with the id the lines above take |
| `{"event":"added","value":{...}}` | The core emitted an event |
| `{"reply":"addNote","value":null}` | A call returned; a screen model's have `"model":1` |
| `{"fail":{"name":"CoreError","code":"invalid","message":"...","stack":"..."}}` | A call or the core failed |
| `{"log":"warn","message":"..."}` | The core logged |
| `{"error":"..."}` | A line in wasn't one of the above |

When the input ends, the core stops after its calls finish, so a script can pipe lines in:

```sh
printf '%s\n' '{"call":"addNote","args":["Oat milk"]}' '{"call":"tscore.state"}' | npx tscore dev --core
```

To use a value from a reply, such as a new note's id, run it from a script that reads each line out before writing the next. Storage is kept in `.tscore/node` between runs; delete that folder to start empty.

## Build each app

Each build compiles the core and writes its API first, so it checks the core and the app together. `Hello` stands for the app's name:

| Folder | Build | Builds on |
| ------ | ----- | --------- |
| `apple` | `xcodebuild -project apple/Hello.xcodeproj -scheme Hello -destination 'generic/platform=iOS Simulator' -derivedDataPath .tscore/xcode -quiet build` for iPhone and iPad, with `-destination generic/platform=macOS` for the Mac | A Mac with Xcode |
| `android` | `./gradlew assembleDebug`, in `android` | Any, with a JDK and the Android SDK |
| `windows` | `dotnet build`, in `windows/Hello` | Windows |
| `linux` | `cargo build`, in `linux` | Linux with GTK 4 and libadwaita |
| `web` | `npm run check` and `npm run build`, in `web` | Any |

To see the app running, `npx tscore dev` with `i`, `m` or `a` builds and opens it on a simulator, the Mac or an Android emulator.

## Debug

- `tscore state [name]` shows what the running debug app's core holds; `tscore call <fn> [args]` calls it, with `args` as a JSON array. Add `--android` for an Android device. Only debug builds of this project answer: they carry the token in `.tscore/control-token`, which a release build leaves out.
- `CoreError`'s stack names the `.ts` line, and LLDB stops at breakpoints on `.ts` lines in the compiled core.
- `tscore --help` lists every command and flag.
