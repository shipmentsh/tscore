import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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
    env: {
      ...process.env,
      ANDROID_NDK_ROOT: androidNdk(),
      TSCORE_WINDOWS_ARM64: windowsArm64() ? "1" : undefined,
    },
  });
  if (status !== 0) fail("scriptc isn't set up; the lines above say why", "setup");
  console.log(`scriptc is in ${installedScriptc}`);
}

/** Whether Visual Studio has its ARM64 build tools, which link ARM64 Windows cores. */
function windowsArm64(): boolean {
  if (process.platform !== "win32") return false;
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  if (!existsSync(vswhere)) return false;
  const tools = "Microsoft.VisualStudio.Component.VC.Tools.ARM64";
  const args = ["-latest", "-products", "*", "-requires", tools, "-property", "installationPath"];
  return spawnSync(vswhere, args, { encoding: "utf8" }).stdout.trim() !== "";
}
