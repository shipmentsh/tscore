# create-tscore

Make an app with [TScore](https://tscore.dev). You write the app's logic once in TypeScript, and TScore compiles it to machine code for iOS, Android, macOS, Windows and Linux. Each platform keeps its own native UI.

```sh
npm create tscore
```

Needs Node 24 or later.

## What you get

- `core/index.ts`, the logic every platform shares, with its tests
- `apple/`, one SwiftUI app for iPhone, iPad and Mac
- `android/`, a Jetpack Compose app
- `windows/`, a WinUI 3 app
- `linux/`, a GTK 4 and libadwaita app in Rust
- `web/`, a React app

Only the platforms you pick are made.

## Options

To skip the questions, for scripts and agents:

| Option         |                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------- |
| `--platforms`  | `web`, `iphone`, `android`, `ipad`, `mac`, `windows`, `linux`, or `all`, comma-separated |
| `--id`         | The app's reverse domain name, like `com.example.myapp`                                  |
| `--no-install` | Leaves out installing its packages                                                       |

## Next

```sh
npm run dev
```

Runs the core and reloads it on every save. Press `i`, `m` or `a` to open the app on the iPhone simulator, the Mac or Android.

## Docs

[tscore.dev](https://tscore.dev/docs)

## License

[MIT](LICENSE)
