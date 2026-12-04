import { createHash } from "node:crypto";

import type { Surface } from "../surface/types.ts";

const digestOf = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** The surface as the running app's generated code sees it, as a digest: docs, samples, grants and where types live
 * don't change it. A reload loads a core only into an app built against the same one. */
export function apiOf(surface: Surface): string {
  const text = JSON.stringify(surface, (key, value) =>
    ["docs", "sample", "grants", "where", "replay"].includes(key) ? undefined : value,
  );
  return digestOf(text, 16);
}

/** The same for each export with the types it reaches, so a reload is refused only when one the app has changed or went. */
export function apiParts(surface: Surface): Record<string, string> {
  const types = new Map(surface.types.map((type) => [type.name, type]));
  const digest = (exported: object) => {
    const reached = new Set<string>();
    const read = (value: unknown) =>
      JSON.stringify(value, function (this: { kind?: string }, key, inner: unknown) {
        if (["docs", "sample", "calls", "budget", "replay"].includes(key)) return undefined;
        if (key === "name" && this.kind === "named") reached.add(inner as string);
        return inner;
      });
    let text = read(exported);
    for (const name of reached) text += read(types.get(name) ?? null);
    return digestOf(text, 8);
  };
  return Object.fromEntries([
    ...[...surface.functions, ...surface.states, ...surface.events, ...surface.models].map(
      (value) => [value.name, digest(value)],
    ),
    ...surface.natives.map((native) => [`native ${native.id}`, digest(native)]),
  ]) as Record<string, string>;
}
