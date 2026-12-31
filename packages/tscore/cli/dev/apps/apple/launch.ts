// Opens a built Apple app: on the iPhone simulator, which this boots when none is, or on the Mac.
import { spawnSync } from "node:child_process";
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

/** The simulator to open on: a booted iPhone, else the one booted last, which boots while the app builds. */
export async function simulator(): Promise<{ udid: string; booted: Promise<void> }> {
  const developer = spawnSync("xcode-select", ["-p"], { encoding: "utf8" });
  if (developer.status !== 0 || developer.stdout.includes("CommandLineTools"))
    fail("the iPhone simulator needs Xcode: install it from the App Store and open it once", "app");
  type Device = { udid: string; name: string; state: string; lastBootedAt?: string };
  const list = JSON.parse(await simctl("list", "devices", "available", "-j")) as {
    devices: Record<string, Device[]>;
  };
  const devices = Object.entries(list.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, all]) => all);
  const phones = devices.filter((device) => device.name.includes("iPhone"));
  const booted = [...phones, ...devices].find((device) => device.state === "Booted");
  if (booted) return { udid: booted.udid, booted: Promise.resolve() };
  const last =
    phones.sort((a, b) => (a.lastBootedAt ?? "").localeCompare(b.lastBootedAt ?? "")).at(-1) ??
    (await makeIPhone());
  console.log(`Starting ${last.name}`);
  const booting = boot(last.udid);
  booting.catch(() => {});
  return { udid: last.udid, booted: booting };
}

async function boot(udid: string) {
  await simctl("boot", udid);
  // Device Hub since Xcode 27, Simulator before.
  if ((await run(["open", "-b", "com.apple.dt.Devices"])).code !== 0)
    await tool(["open", "-b", "com.apple.iphonesimulator"]);
  await simctl("bootstatus", udid);
}

/** Makes an iPhone simulator of the newest model on the newest iOS, downloading iOS from Apple first when there's none. */
async function makeIPhone(): Promise<{ udid: string; name: string }> {
  type Runtime = {
    platform: string;
    identifier: string;
    supportedDeviceTypes: { name: string; identifier: string; productFamily: string }[];
  };
  const runtimes = async () =>
    (
      JSON.parse(await simctl("list", "runtimes", "available", "-j")) as { runtimes: Runtime[] }
    ).runtimes.filter((runtime) => runtime.platform === "iOS");
  let all = await runtimes();
  if (all.length === 0) {
    console.log("Downloading the iOS simulator from Apple, which takes a while");
    const downloaded = spawnSync("xcodebuild", ["-downloadPlatform", "iOS"], { stdio: "inherit" });
    if (downloaded.status !== 0)
      fail("couldn't download the iOS simulator: install it in Xcode's Components settings", "app");
    all = await runtimes();
  }
  const runtime =
    all.at(-1) ??
    fail("there's no iOS simulator: install one in Xcode's Components settings", "app");
  const number = (name: string) => Number(/^iPhone (\d+)(?: Pro)?$/.exec(name)?.[1] ?? 0);
  const type = runtime.supportedDeviceTypes
    .filter((each) => each.productFamily === "iPhone")
    .sort((a, b) => number(a.name) - number(b.name) || b.name.length - a.name.length)
    .at(-1);
  if (!type) return fail(`${runtime.identifier} has no iPhone to make a simulator of`, "app");
  console.log(`Making a simulator: ${type.name}`);
  const udid = (await simctl("create", type.name, type.identifier, runtime.identifier)).trim();
  return { udid, name: type.name };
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
