# Contributing

## Layout

```
packages/tscore/
  src/        the core's runtime: state, events, actions, natives, web APIs, the Node host for tests
  cli/        the tscore command: check, generate, build, dev, state, call
  hosts/      one native host per platform, and PROTOCOL.md, the messages between host and core
  scriptc/    the pinned scriptc version, our patches, and setup.sh
  test/       Vitest tests, and kitchen/: a core that uses every feature, with a check app per platform
packages/create-tscore/
  src/        npm create tscore, which carries the starter
starters/basic/   the app it makes
```

## Setup

Node 24 or later, and bun to install:

```sh
bun install                               # also builds the CLI into packages/tscore/dist
node packages/tscore/cli/index.ts setup   # puts scriptc 0.5.2 with the patches into ~/.tscore, once
```

`TSCORE_SCRIPTC` pointing at a scriptc build's `packages/cli/dist/main.js` overrides the install, for working on the patches.

## Checks

```sh
bun run test                                # runtime, surface and starter tests, in Vitest, any system
node packages/tscore/test/native.ts apple   # the kitchen core under the Swift host: Mac, then the iOS simulator
node packages/tscore/test/native.ts android # under the Kotlin host, on a running emulator
node packages/tscore/test/native.ts csharp  # under the C# host
node packages/tscore/test/native.ts linux   # under the Rust host
```

`apple` needs a Mac with Xcode. `csharp` runs on Windows against the core's DLL, from a Developer Command Prompt for Visual Studio, or on a Mac against the core built as a dylib. `android` runs wherever the Android SDK does. `linux` runs on Linux, or elsewhere in a Debian container ([`test/linux.Dockerfile`](packages/tscore/test/linux.Dockerfile)): Apple's [container](https://github.com/apple/container) on a Mac that has it, otherwise Docker or Podman. CI runs the ones a change can affect, and all of them when started by hand.

With `--dev`, each runs the same checks with the core in `tscore dev`, then saves it and checks the reload. On a Mac it does that once more as an iPhone on a cable would, through a usbmuxd of its own ([`test/cable.ts`](packages/tscore/test/cable.ts)).

`test/swap.ts` saves native UI while `tscore dev` runs an app of two modules, and checks what it shows: it swaps, keeps its state, and is built again for what can't be swapped.

```sh
node packages/tscore/test/swap.ts mac       # or ios, or android, on a running emulator
```

A change to a host, the protocol or the generators runs the check for each platform it touches. A change to `src/` or `cli/` runs all of them. Apps and the native build phases run the CLI from `dist/`, and web apps the runtime, so a change to `cli/`, or to `src/` for the web, needs `bun run --filter @shipmentsh/tscore build` (or `bun install`) before an app sees it. Cores compile `src/` directly.

## Rules

- The protocol, the C ABI and the generated APIs change together, in every host, in one change.
- The scriptc patches only hold what tscore can't do without. Compiler fixes go to [scriptc](https://github.com/vercel-labs/scriptc) first, and leave the patches once a release has them.
- A change to the patches or `setup.sh` starts the `scriptc` workflow, which builds the prebuilt scriptc for each system in about 90 minutes and opens a pull request with its lines for `prebuilt.txt`. tscore can't be published until that's merged.
- The hosts use only their platform's own libraries. A new dependency needs a reason in the change.
- Comments say what the code can't. Behavior goes in the README or PROTOCOL.md.
