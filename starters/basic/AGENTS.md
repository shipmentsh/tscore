# Agents

The app's logic is in `core/`, in TypeScript that TScore compiles to native code. Before changing it or the apps that use it, read `node_modules/tscore/docs/agents.md`: the full API, the generated API in each language, testing, and what compiles.

After changing `core/`, run `npx tscore check`: it shows what won't compile, at its line. The first time, run `npx tscore setup`, which gets the compiler.
