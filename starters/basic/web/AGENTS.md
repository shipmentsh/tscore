# Agents

The web app for the core in `../core`, imported as `@core`, on Next.js's API with [vinext](https://github.com/cloudflare/vinext) and Vite+. Read `../AGENTS.md` first.

- The core runs in the browser. Components read its values with `useValue` from `tscore/react` and call its functions directly, in `"use client"` components.
- During server rendering, `tscore/native` storage waits for the browser, so the page renders each value's initial value.
- `npm run check` runs the route types, format, lint and type check.
