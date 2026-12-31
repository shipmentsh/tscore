# Cross-platform parity

Goal: work on one platform, say iOS on a Mac, and the Android app is right without looking at it. The UI stays real SwiftUI and Jetpack Compose. Instead of one shared UI codebase, tools and the agent check the other platform.

Four parts, built in this order:

1. Synced dev: both apps side by side, on one core, following each other.
2. Structure check: each screen's controls and text match across platforms.
3. Screenshots: every screen and state on both platforms, in one gallery.
4. Agent rules: a UI change isn't done until both platforms pass.

Not in scope: our own simulators, a compiler from TSX, pixel diffs between platforms.

## Devices

- iOS: Xcode's Simulator.
- Android: Google's emulator with ARM64 system images, started from a snapshot. On Apple silicon it runs on Hypervisor.framework. It has a headless mode (`-no-window`) and a gRPC API with a screen stream. Mac emulators like BlueStacks and MuMu are built for games, without Google's system images or dev tools.
- Expo Simulators (cloud, $0.10 a minute) and Radon (inside VS Code) aren't needed. Cloud devices may matter for CI later.

## 1. Synced dev

`tscore dev` with `b` (or `--both`) builds and opens the iOS and Android apps. It places the Simulator's window on the left half of the screen and the emulator's on the right.

**One core.** Today each app that connects gets its own core. With `b`, both apps attach to one core, so they share states, storage and sign-in, and a change made in one shows in the other. Each app still opens its own screen models, which read the same states.

**Following.** The core already sees each screen open, as `{"open":"noteScreen","args":[3]}`, and each close. In synced dev it sends that to the other app as `{"follow":{"open":"noteScreen","args":[3]}}`. A debug build that registers a handler navigates to the same screen:

```swift
tscoreFollow { open in path.append(Route(open)) }
```

```kotlin
tscoreFollow { open -> navController.navigate(open.route) }
```

The starters register it. An app without it still shares states, it just doesn't follow. Release builds leave the handler out.

**Inputs.** Text typed into a screen's input in one app sets the same input in the other app's screen model of the same name and arguments. This comes after following.

**Reload.** A save restarts the core once, and the SwiftUI and Compose swaps that work today apply in both apps.

Later: one window showing both screens, from the emulator's gRPC stream and the Simulator's window. Only if placing two windows side by side isn't enough.

## 2. Structure check

`tscore parity` renders each screen on both platforms and compares what's on it.

**Screens and states.** A screen is a view that takes a screen model. Its states come from the model's previews: `NotesScreenModel.preview()` is filled with samples today. Named previews, exported beside the model, add states such as an empty list, a failure or `pending` (the API is to be decided):

```ts
export const notesScreenPreviews = { empty: { notes: [] }, failed: { addNote: "failure" } };
```

**Rendering, without navigating.**
- Android: Compose previews render on the JVM with Roborazzi. No emulator is needed, and it takes seconds.
- iOS: a test bundle in the Simulator hosts each preview in a window.

**The tree.** Each render's accessibility tree, as `{ role, id, label, value, enabled }`:
- Android: Compose semantics.
- iOS: the hosted view's accessibility elements.

Roles are mapped across platforms, for example a SwiftUI `Toggle` and a Compose `Switch` are both `switch`.

**The comparison.** For each screen and state it fails when:
- an id is on one platform and not the other
- the same id has a different role or label
- text is on one platform and not the other

It prints both sides at the line. An element marked for one platform, `.tscorePlatformOnly()` and `Modifier.tscorePlatformOnly()`, is left out of the comparison. Navigation bars and other system parts the frameworks add are ignored.

`tscore parity --changed` checks only screens whose files changed since the last commit.

**Coverage.** It also fails when a screen model is used by one app's views but not the other's.

## 3. Screenshots

The same renders save images: each screen, state, light and dark, at phone and tablet sizes, on both platforms.

- **Regressions:** each platform is compared only with its own last images, kept in `screens/ios` and `screens/android`. A change shows as before and after.
- **Gallery:** `tscore parity --open` shows each screen and state with iOS and Android side by side, changed ones first.
- **Review:** `tscore parity --review` asks a vision model about each changed pair: whether both show the same content, and whether each looks right for its platform. It runs when asked, not in CI, since it costs money.
- **Videos:** only for flows named in a file, later.

## 4. Agent rules

In `docs/agents.md` and the starters' `AGENTS.md`:

- A UI change changes both apps in the same turn.
- It's done when both apps build, `tscore parity --changed` passes, and the agent has looked at the changed screens in the gallery.
- A table of SwiftUI to Compose equivalents: views, modifiers, state, navigation, sheets, lists and animations.
- Ids: every control and text a person acts on or reads gets the same `accessibilityIdentifier` and `testTag`.

The agent runs Android itself, with JVM renders or a headless emulator, so the person working on iOS never has to.

## Build order

1. Synced dev: `b`, both apps on one core, windows placed side by side.
2. Following, with the handler in the starters.
3. Previews with named states, and the structure check on them.
4. Screenshots, regressions and the gallery.
5. Agent rules and the SwiftUI to Compose table.
6. Input mirroring, `--review`, and flow videos.

## Open questions

- Should strings come from one shared file for both apps, so the check can match text by key?
- Where should screenshots live: in the repo (`screens/`), or only in `.tscore/` with the gallery?
- Should the structure check run in each save's background check, or only when asked and in CI?
- Mac and the web: include them in the check later, or keep it to iOS and Android?
