// What the browser says about itself, for system.*.
import type { SystemNews } from "../host/serve.ts";

export function watchSystem(tell: (news: SystemNews) => void): void {
  const now = (): SystemNews => ({
    active: document.visibilityState === "visible",
    online: navigator.onLine,
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  // After the core's module has run, so values it makes while loading match the server's render.
  queueMicrotask(() => tell({ platform: "web", appVersion: appVersion(), ...now() }));
  for (const [target, event] of [
    [document, "visibilitychange"],
    [window, "online"],
    [window, "offline"],
    [window, "languagechange"],
  ] as const)
    target.addEventListener(event, () => tell(now()));
}

/** The web app's version, which its Vite config defines as VITE_APP_VERSION; "" without one. */
function appVersion(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, unknown> }).env;
  const version = env?.["VITE_APP_VERSION"];
  return typeof version === "string" ? version : "";
}
