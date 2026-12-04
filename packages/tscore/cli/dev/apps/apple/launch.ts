// Opens a built Apple app: on the iPhone simulator, which this boots when none is, or on the Mac.
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { fail } from "../../../errors.ts";
import { run } from "../../../tools.ts";
import type { Open } from "../open.ts";
import { tool } from "../tool.ts";
import type { Built } from "./xcode.ts";

const simctl = (...args: string[]) => tool(["xcrun", "simctl", ...args]);

/** Installs and opens the app, again if it runs, and finds its files for the swaps. */
export async function launchApple(open: Open, { app, device }: Built) {
  if (!device) {
    await quit(app);
    await tool(["open", "-n", app]);
    return;
  }
  const id = await bundleId(app);
  await simctl("install", device, app);
  if (open.swap)
    open.swap.resources = (await simctl("get_app_container", device, id, "app")).trim();
  await simctl("launch", "--terminate-running-process", device, id);
}

/** The simulator to open on: a booted iPhone, else the one booted last, which this boots. */
export async function simulator(): Promise<string> {
  type Device = { udid: string; name: string; state: string; lastBootedAt?: string };
  const list = JSON.parse(await simctl("list", "devices", "available", "-j")) as {
    devices: Record<string, Device[]>;
  };
  const devices = Object.entries(list.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, all]) => all);
  const phones = devices.filter((device) => device.name.includes("iPhone"));
  const booted = [...phones, ...devices].find((device) => device.state === "Booted");
  if (booted) return booted.udid;
  const last = phones
    .sort((a, b) => (a.lastBootedAt ?? "").localeCompare(b.lastBootedAt ?? ""))
    .at(-1);
  if (!last) return fail("there's no iPhone simulator: add one in Xcode's Devices window", "app");
  console.log(`Starting ${last.name}`);
  await simctl("boot", last.udid);
  await tool(["open", "-a", "Simulator"]);
  await simctl("bootstatus", last.udid);
  return last.udid;
}

async function bundleId(app: string): Promise<string> {
  const plist = join(app, "Info.plist");
  return (await tool(["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", plist])).trim();
}

/** Ends the Mac app if it runs: SIGTERM first, then SIGKILL if it hasn't ended within 2 s. */
async function quit(app: string) {
  const running = `${app}/Contents/MacOS/`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const signal of ["-TERM", "-KILL"]) {
    if ((await run(["pkill", signal, "-f", running])).code !== 0) return;
    for (let waited = 0; waited < 2000; waited += 50) {
      await sleep(50);
      if ((await run(["pgrep", "-f", running])).code !== 0) return;
    }
  }
}
