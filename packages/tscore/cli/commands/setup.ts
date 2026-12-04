import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { androidNdk } from "../android/sdk.ts";
import { installedScriptc } from "../build/scriptc.ts";
import { fail } from "../errors.ts";
import { which } from "../tools.ts";

/** tscore setup: puts the pinned, patched scriptc into ~/.tscore, once per machine, downloaded where it's prebuilt. */
export function setup() {
  const sh =
    which("sh") ?? fail("tscore setup needs sh: on Windows, run it from Git Bash", "setup");
  const script = join(import.meta.dirname, "..", "..", "scriptc", "setup.sh");
  const { status } = spawnSync(sh, [script, installedScriptc], {
    stdio: "inherit",
    env: { ...process.env, ANDROID_NDK_ROOT: androidNdk() },
  });
  if (status !== 0) fail("scriptc isn't set up; the lines above say why", "setup");
  console.log(`scriptc is in ${installedScriptc}`);
}
