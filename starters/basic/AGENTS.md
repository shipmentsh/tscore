# Agents

The app's logic is in `core/`, in TypeScript that TScore compiles to native code. Before changing it or the apps that use it, read `node_modules/tscore/docs/agents.md`: the full API, the generated API in each language, testing, and what compiles.

Check each change:

- `npx tscore check` after changing `core/`: it shows what won't compile, at its line. The first time, it gets the compiler. `npm run check` checks formatting and lint.
- `npm test` runs the core's tests, `core/*.test.ts`.
- `npx tscore dev --core` runs the core with no app: each line in is a call, an input or a screen model to open, like `{"call":"addNote","args":["Oat milk"]}`, and each line out is JSON.
- `npx tscore api swift` (or `kotlin`, `csharp`, `rust`) prints the core's API as that app sees it, to read before writing UI code.
- `apple/`: `xcodebuild -project apple/Hello.xcodeproj -scheme Hello -destination 'generic/platform=iOS Simulator' -derivedDataPath .tscore/xcode -quiet build` for iPhone and iPad, with `-destination generic/platform=macOS` for the Mac.
- `android/`: `./gradlew assembleDebug`, in `android`.
- `windows/`: `dotnet build`, in `windows/Hello`, on Windows.
- `linux/`: `cargo build`, in `linux`, on Linux.
- `web/`: `npm run check` and `npm run build`, in `web`.
