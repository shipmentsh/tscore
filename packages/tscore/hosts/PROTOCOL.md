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
| `{id: -1, active?, online?}`                    | The app went to the background or came back; the network went or came back.           |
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
| `{op: "fetch" \| "websocket.*" \| "sqlite.*" \| "secret.*" \| "kv.*", ...}` | I/O, checked against the grants.                                                                                |
| `{op: "log", level, message}`                                               | A line for the platform's log.                                                                                  |

## Inputs

The UI owns an input while the person edits it. Setting one changes the local copy at once, sends `{input, seq}` and remembers `seq` as the last sent. A `state` with `echo` only records that `seq` as acknowledged; its value is already on screen. A `state` without `echo` is the core changing the value itself, and replaces the local copy only when every sent `seq` is acknowledged, so the cursor never jumps.

## Strict values

Each host decodes values into the generated types strictly: a missing field, a wrong type or an unknown field fails with the field's path, is logged, and the last good value stays.

## Grants

The core's entry file exports `grants`, and the host refuses every I/O request they don't name, with code `refused` and the grant it needs. `kind value` grants (`sqlite.open notes.db`, `secret.keep token`) match exactly. A URL grant (`net.fetch https://api.example.com/v1`) covers that URL, the paths under it and its query strings. The host checks the URL as it will send it, after its platform's parser normalizes it, and refuses any URL whose path still holds a `.` or `..` segment, plain or percent-encoded.

## tscore dev

A debug build runs its core in `tscore dev` while that's running. The host connects to a loopback port, the first word of `.tscore/reload/dev`, or 45000 plus the name's hash for a sandboxed Mac app that can't read it (on Android, the abstract socket `tscore-dev-<name>`, from adb's own user only), and the messages above go over it as JSON lines.

On an iPhone or iPad, which can't reach the Mac, the app listens on that port of its own loopback instead, and `tscore dev` connects to it through usbmuxd when it's plugged in. Each connection's first line is `tscore dev`'s. `{"core": folder}` becomes the core's connection, where the app goes on as below. `{"local": folder}` waits until the app has a request for a localhost port its grants name: the app sends `{"port": n}`, and from there it's the Mac's port.

1. The host sends `{"attach": {id, folder, api, platform, device, app, resources?}}`: a new `id` for each run of the app, the app's `.tscore/reload` folder, each export's digest, and for a Swift app its resource folder.
2. The answer is `{"attached": true}` once a core is ready, or `{"refused": why}`. A host starting up waits 1 s for it, then runs the compiled core, and keeps trying every 500 ms.
3. Each line after that is a message. A blank line from `tscore dev` ends each turn of the core's.

One connection is one core. When it closes, the host fails the calls that core had as `reload`, drops its I/O and timers, and connects again. It sends the new core `{id: 0, restore}`, the last `active` and `online`, the last successful call of each function marked `replay` (as `id: -1`), and each open screen model with its inputs' values, then the calls the old core never got.

| Line                                    | Meaning                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{op: "standin"}`                       | From a stand-in, the core of a debug build made while `tscore dev` runs: there's nothing in it, so what's for the core waits.                                                                                                                                                                                                                           |
| `{op: "swap", path}`                    | To a Swift app: load this library and draw again. It answers `{"swapped": failure}`, empty when it worked.                                                                                                                                                                                                                                              |
| `{op: "swap", data, classes, reset}`    | To an Android app: load this dex, in base64. Each of `classes` is `{name, copy, built?, shapes}`: the class to send calls to `copy`, and its functions' shapes, with `built` the running ones' where this is the first. `reset` is the keys of the groups to draw from nothing. It answers `{"swapped": failure, "threw"}`, with what drawing it threw. |
| `{"ask": {call, args, model, android}}` | As a connection's first line, instead of `attach`: `tscore state` and `tscore call`, for the app that connected last.                                                                                                                                                                                                                                   |
