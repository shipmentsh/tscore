## Summary

<!-- What changed and why? -->

## Checklist

- [ ] `bun run check` passes with 0 errors and 0 warnings
- [ ] `bun run test` passes
- [ ] If the protocol, C ABI, or generated APIs changed, all four hosts (Swift, Kotlin, C#, Rust), `PROTOCOL.md`, and the Node/web hosts were updated together
- [ ] If `packages/tscore/hosts/` was touched, no unnecessary external host dependencies were added
- [ ] Relevant platform checks were run (`test/native.ts` / `test/swap.ts`)
