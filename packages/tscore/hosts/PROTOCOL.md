# The core's messages

Every host speaks the same JSON with the core: it passes each message to `receive`, and the core hands its own to `send`. Values (`args`, `value`) are JSON text inside the JSON, so a host can pass them on to its decoder without reading them.

## Host to core

| Message                                         | Meaning                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| `{id, call, args}`                              | Call an exported function. `args` is a JSON array.                                    |
| `{id, call, model, args}`                       | Call a screen model's action.                                                         |
| `{id: -1, open, model, args}`                   | Open the screen model `open` under the id the host picked (unique per core, never 0). |
| `{id: -1, input, model, value, seq}`            | Set an input. `model` is 0 for an exported input. `seq` counts up per core.           |
| `{id: -1, release: model}`                      | The screen closed: stop the model's values.                                           |
| `{id: -1, active?, online?, platform?, ...}`    | What the device says; see System values. Each field is sent when it changes.          |
| `{id: -1, changed: path}`                       | Something else wrote the database at `path`, such as another tab on the web.          |
| `{id: 0, restore: {name: value}}`               | After a dev reload: the old core's state values.                                      |
| `{id, call: "tscore.background", args: [name]}` | Run a background task.                                                                |
| `{id, ok, value, more?}`                        | Answer a request. `more` keeps a stream open. A failure's value is `{code, message}`. |

## Core to host

| Message                                                                     | Meaning                                                                                                         |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `{op: "reply", id, value}` / `{op: "fail", id, error}`                      | A call's answer. `error` is `{name, message, code, stack}`.                                                     |
| `{op: "state", name, value, model?, echo?}`                                 | A value changed. `echo` is the `seq` of the input that made the change.                                         |
| `{op: "event", name, value, model?}`                                        | An event.                                                                                                       |
| `{op: "native", id, name, method, args, stream?}`                           | Call a native interface's method. `id: 0` is a notice: the host never answers it, since `{id: 0}` is `restore`. |
| `{op: "native.stop", target}`                                               | Stop the native stream with id `target`.                                                                        |
| `{op: "timer", id, ms}`, `{op: "cancel", target}`                           | Timers. `ms: 0` is `scheduler.yield()`.                                                                         |
| `{op: "fetch" \| "fetch.cancel" \| "websocket.*" \| "sqlite.*" \| "secret.*" \| "kv.*" \| "file.*" \| "crypto.*", ...}` | I/O, checked against the grants; see I/O and Crypto.                                  |
| `{op: "log", level, message}`                                               | A line for the platform's log.                                                                                  |

## System values

A host sends `{id: -1, platform, appVersion, locale, timeZone}` as it starts the core, and `active` and `online` when they change, and the locale and time zone again when the person changes them. The C# and Rust hosts take `active` from the app (`SetActive`, `set_active`), since only its windows know, and the locale stays what the process started with on Windows and Linux. `platform` is one of `ios`, `ipados`, `macos`, `visionos`, `android`, `windows`, `linux`, `web` or `node`. `appVersion` is the app's own version string (`CFBundleShortVersionString`, `versionName`, the package version), `locale` a BCP 47 tag such as `en-GB`, and `timeZone` an IANA name such as `Europe/London`.

## I/O

Each request is a message with an `id`; the host answers `{id, ok: true, value}` with the value as JSON text, or `{id, ok: false, value: {code, message}}`. Bytes travel as base64 (RFC 4648, with padding).

| Request                                                    | Answer `value`                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `fetch {url, method, headers, body?, bytes?}`              | `{status, statusText, url, headers, body}`, or `bytes` (base64) in place of `body` when the body isn't UTF-8. A request carries `bytes` (base64) in place of `body` when the core sends bytes. |
| `fetch.cancel {target}`                                    | Notice (no answer): cancels the in-flight `fetch` with id `target`, which then gets no answer at all, neither value nor failure. An answered fetch or an unknown id is ignored. |
| `sqlite.open {path}`                                       | The database's handle, a number.                                                                                 |
| `sqlite.exec {db, sql}`                                    | `null`                                                                                                           |
| `sqlite.run {db, sql, params}`                             | `{changes, lastInsertRowid}`                                                                                     |
| `sqlite.get {db, sql, params}`                             | The first row as an object by column name, or `null` when there are none.                                        |
| `sqlite.all {db, sql, params}`                             | The rows, as objects by column name.                                                                             |
| `sqlite.close {db}`                                        | `null`                                                                                                           |
| `secret.get {name}` / `secret.set {name, value}` / `secret.delete {name}` | The string or `null` / `null` / `null`.                                                           |
| `kv.get {name}` / `kv.set {name, value}` / `kv.delete {name}` | The string or `null` / `null` / `null`.                                                                       |
| `kv.keys {}`                                               | Every key, as an array of strings sorted by code unit.                                                           |
| `file.read {path}`                                         | The file's bytes as a base64 string, or `null` when there's no file.                                            |
| `file.write {path, data}`                                  | `null`. `data` is base64. Makes the folders above it, and replaces the file whole through `<name>.new#` beside it, so a reader never sees half. |
| `file.list {path}`                                         | The names in the folder, files and folders alike, sorted by code unit, without names ending `.new#` (a write a crash cut off); `[]` when there's no folder. |
| `file.delete {path}`                                       | `null`. Deletes a file, or a folder and everything in it. A missing one is fine.                                 |

SQLite parameters and cells are strings, numbers, `null`, or `{"bytes": base64}` for a blob. Integers outside ±2^53 lose precision as in JavaScript.

`kv` and `secret` names are any string, the empty one too. Wherever a host keeps one file per name, every host names the file the same way, so no name is refused and no two names share a file, on any file system:

- `k` and the name's UTF-8 bytes in lowercase hex: `a b` is `k612062`, and the empty name is `k`.
- When that's longer than 200 characters, `h` and the lowercase hex SHA-256 of the name's UTF-8 bytes instead, and the file starts with the name: its UTF-8 length in decimal, a newline, then the name's bytes, then the value.

`kv.keys` reads the names back from the file names and the `h` files' first lines, and skips every other file, such as one it was still writing.

Paths for `sqlite.open` and `file.*` start with `app:/`, the app's own storage: a `files` folder in the core's folder, `tscore/<core>/files` under Application Support on Apple platforms, `noBackupFilesDir` on Android, `LocalFolder` for a packaged Windows app, `%LOCALAPPDATA%\<app id>\tscore\<core>` for an unpackaged one, and `$XDG_DATA_HOME/<app id>/tscore/<core>` on Linux, beside the host's own `kv`, `secrets` and `kept` folders. The app id is the app's own: the `GApplication` id on Linux, the package family name or else the entry assembly's name on Windows, so two apps whose cores share a name never share storage. Secrets are kept under the app id too; on the web, a `files` folder in OPFS. A path with an empty, `.` or `..` segment after `app:/`, or a segment holding `:`, `\` or NUL, is refused with code `invalid` on every host, before the grant is checked.

## Crypto

`crypto.subtle` sends one request per operation, and each answer is the whole result. Bytes are base64 as above. Keys travel as JWKs (RFC 7517) holding only the key's own members: `kty`, `crv`, `k`, `x`, `y`, `d`, `n`, `e`, `p`, `q`, `dp`, `dq`, `qi`, in base64url without padding. A private EC or OKP key may come without `x` and `y`, as a PKCS#8 key can: the host derives its public key when it needs one. `hash` is `SHA-1`, `SHA-256`, `SHA-384` or `SHA-512`. The core checks usages, formats and lengths before it asks, and turns raw, SPKI and PKCS#8 keys into JWKs, so a host only computes. Crypto needs no grant.

| Request                                                                | Answer `value`                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `crypto.digest {hash, data}`                                           | The digest.                                                                                          |
| `crypto.hmac {hash, key, data}`                                        | The HMAC of `data` under the `oct` key. HKDF is built on this in the core.                           |
| `crypto.encrypt {key, iv, data, additionalData?}`                      | AES-GCM: the ciphertext with its 16-byte tag after it.                                               |
| `crypto.decrypt {key, iv, data, additionalData?}`                      | AES-GCM: the plaintext. A tag that doesn't match fails with code `failed`.                           |
| `crypto.pbkdf2 {hash, key, salt, iterations, length}`                  | `length` bits (a multiple of 8) of PBKDF2 over the `oct` key's bytes.                                |
| `crypto.generate {name, namedCurve?, modulusLength?, publicExponent?}` | A new private JWK with its public members: `ECDSA` or `ECDH` on `P-256` or `P-384`, `Ed25519`, `X25519`, or `RSASSA-PKCS1-v1_5` or `RSA-PSS` of `modulusLength` bits. |
| `crypto.sign {name, hash?, saltLength?, key, data}`                    | The signature: `r` and `s` side by side for `ECDSA` (IEEE P1363, as the web gives), Ed25519's 64 bytes, or RSA's. `hash` is the one to sign with; RSA-PSS adds `saltLength` in bytes. |
| `crypto.verify {name, hash?, saltLength?, key, data, signature}`       | `true` or `false`. A signature that doesn't parse is `false`, not a failure.                         |
| `crypto.derive {name, key, public}`                                    | `ECDH` or `X25519`: the whole shared secret of the private `key` and the other side's `public` key.  |

A host that can't do an algorithm, such as Ed25519 on Android 14, fails with code `unsupported`, which the core throws as a `NotSupportedError`. Any other failure is code `failed`, thrown as an `OperationError`.

## Inputs

The UI owns an input while the person edits it. Setting one changes the local copy at once, sends `{input, seq}` and remembers `seq` as the last sent. A `state` with `echo` only records that `seq` as acknowledged; its value is already on screen. A `state` without `echo` is the core changing the value itself, and replaces the local copy only when every sent `seq` is acknowledged, so the cursor never jumps.

## Strict values

Each host decodes values into the generated types strictly: a missing field, a wrong type or an unknown field fails with the field's path, is logged, and the last good value stays.

## Grants

The core's entry file exports `grants`, and the host refuses every I/O request they don't name, with code `refused` and the grant it needs. `kind value` grants (`sqlite.open notes.db`, `secret.keep token`) match exactly. A `files.keep app:/photos` grant covers that folder and every path under it. `kv` needs no grant. A URL grant (`net.fetch https://api.example.com/v1`) covers that URL, the paths under it and its query strings. `tscore build` writes each URL grant as URL parsers do (host case, default port, percent-encoding, IDN, IPv6), and the Node host does the same, so every host compares the same text. The host checks the URL as it will send it, after its platform's parser normalizes it, and refuses any URL whose path still holds a `.` or `..` segment: plain or percent-encoded, between `/`, `\`, `%2f` or `%5c` (all separators), and with or without a path parameter after it (`..;`, `..;jsessionid=x` and `.;` are dot segments too). The query and fragment aren't checked. Redirects are followed by the host one hop at a time, at most 20, and each hop's URL is checked the same way. The method changes as fetch changes it: 301 and 302 turn a POST into a GET, 303 turns any method but GET and HEAD into a GET, and 307 and 308 keep the method and body. A hop turned into a GET has no body and drops `Content-Type`, `Content-Length`, `Content-Encoding`, `Content-Language` and `Content-Location`. Once a hop leaves the first request's origin, `Authorization`, `Cookie` and `Proxy-Authorization` are dropped from it and every later hop, even one back at the first origin.

## Control

A debug build listens on `127.0.0.1`, port 47000 plus the core name's FNV-1a hash modulo 2000, for `tscore state` and `tscore call`. Each connection sends one line, `{call, args, model, token}`, and the host passes the whole line to the core as the call `tscore.control` with `args` `[line]`, then answers with one line, `{ok, value}` or `{ok: false, code, message}`. The core runs the call only when `token` is the one tscore wrote to `.tscore/control-token`, a file only its owner can read, and built into the debug core. Release builds don't listen.

## tscore dev

A debug build runs its core in `tscore dev` while that's running. The host connects to a loopback port, the first word of `.tscore/reload/dev`, or 45000 plus the name's hash for a sandboxed Mac app that can't read it (on Android, the abstract socket `tscore-dev-<name>`, from adb's own user only), and the messages above go over it as JSON lines.

On an iPhone or iPad, which can't reach the Mac, the app listens on that port of its own loopback instead, and `tscore dev` connects to it through usbmuxd when it's plugged in. Each connection's first line is `tscore dev`'s. `{"core": folder}` becomes the core's connection, where the app goes on as below. `{"local": folder}` waits until the app has a request for a localhost port its grants name: the app sends `{"port": n}`, and from there it's the Mac's port. `tscore dev` connects only ports the core's own grants name, so another app on the phone listening there first reaches nothing else on the Mac.

1. The host sends `{"attach": {id, folder, api, platform, device, app, resources?}}`: a new `id` for each run of the app, the app's `.tscore/reload` folder, each export's digest, and for a Swift app its resource folder.
2. The answer is `{"attached": true}` once a core is ready, or `{"refused": why}`. A host starting up waits 1 s for it, then runs the compiled core, and keeps trying every 500 ms.
3. Each line after that is a message. A blank line from `tscore dev` ends each turn of the core's.

One connection is one core. When it closes, the host fails the calls that core had as `reload`, drops its I/O and timers, and connects again. It sends the new core `{id: 0, restore}`, the last system values, the last successful call of each function marked `replay` (as `id: -1`), and each open screen model with its inputs' values, then the calls the old core never got.

| Line                                    | Meaning                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{op: "standin"}`                       | From a stand-in, the core of a debug build made while `tscore dev` runs: there's nothing in it, so what's for the core waits.                                                                                                                                                                                                                           |
| `{op: "swap", path}`                    | To a Swift app: load this library and draw again. It answers `{"swapped": failure}`, empty when it worked.                                                                                                                                                                                                                                              |
| `{op: "swap", data, classes, reset}`    | To an Android app: load this dex, in base64. Each of `classes` is `{name, copy, built?, shapes}`: the class to send calls to `copy`, and its functions' shapes, with `built` the running ones' where this is the first. `reset` is the keys of the groups to draw from nothing. It answers `{"swapped": failure, "threw"}`, with what drawing it threw. |
| `{op: "follow", name, args, value}`    | In `tscore dev --both`: the app beside this one opened (`value: "open"`) or closed (`"close"`) the screen model `name` with `args`. The host passes it to the app's `followScreens` handler. Both apps share one core: the first app's messages go to it as they are, and the Android app's ids, models and seqs are shifted past the first app's own; its device news, restored values and replayed calls are dropped. |
| `{"ask": {call, args, model, android, token}}` | As a connection's first line, instead of `attach`: `tscore state` and `tscore call`, for the app that connected last. The core checks `token` as under Control.                                                                                                                                                                                     |
