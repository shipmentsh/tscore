import type { Values } from "../args.ts";
import { devCore } from "../dev/core.ts";
import { startDev } from "../dev/index.ts";
import { reloadTargets, type ReloadTarget } from "../dev/native-round.ts";
import { fail } from "../errors.ts";

/** tscore dev: the core in Node for the debug apps, or with --native compiled, or with --core on its own. */
export function dev(values: Values, [entry]: string[]) {
  if (values.core) return devCore(process.cwd(), entry);
  const { native } = values;
  if (native !== undefined && !(reloadTargets as readonly string[]).includes(native))
    fail(`--native is ${reloadTargets.join(", ")}, not ${native}`, "usage");
  const open = (["ios", "mac", "android"] as const).filter((kind) => values[kind]);
  if (values.both && open.length > 0)
    fail("--both opens the iPhone and Android apps: leave out --ios, --mac and --android", "usage");
  if (native && (open.length > 0 || values.both))
    fail(
      "--native reloads an app you opened yourself: leave out --ios, --mac, --android and --both",
      "usage",
    );
  if (native && values.inspect)
    fail("--inspect debugs the core in Node: leave out --native", "usage");
  return startDev(process.cwd(), entry, native as ReloadTarget | undefined, open, values);
}
