// Whether a connected app was built against the core's API as it is now.
import type { App } from "./messages.ts";
import { cores, tell, type Connection } from "./state.ts";

const told = new Set<string>();

/** The exports the app was built with that are gone or different now. */
export function changedIn(app: App): string[] {
  if (Object.keys(cores.api).length === 0) return [];
  return Object.keys(app.api).filter((name) => cores.api[name] !== app.api[name]);
}

export function checkApi(connection: Connection) {
  const changed = changedIn(connection.app);
  connection.outdated = changed.length > 0;
  if (connection.outdated) outdated(connection.app, changed);
}

/** Tells tscore dev once of each change an app is behind. */
export function outdated(app: App, changed: string[]) {
  const key = `${app.id} ${changed.map((name) => `${name}${cores.api[name]}`).join(" ")}`;
  if (told.has(key)) return;
  told.add(key);
  tell({ type: "outdated", app, changed });
}
