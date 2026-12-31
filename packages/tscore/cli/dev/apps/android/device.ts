// The Android devices tscore dev opens apps on: an emulator it starts when none is connected, and each one's way back to it.
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { adb, adbOn, androidDevices, devicesIn } from "../../../android/adb.ts";
import { androidSdk } from "../../../android/sdk.ts";
import { fail } from "../../../errors.ts";
import { run, which } from "../../../tools.ts";
import { tool } from "../tool.ts";

/** Opens the app on every device, again if it runs. */
export async function launchAndroid(id: string) {
  const start = `monkey -p ${id} -c android.intent.category.LAUNCHER 1`;
  const started = await Promise.allSettled(
    (await androidDevices()).map(async (device) => {
      await tool([...adbOn(device), "shell", "am", "force-stop", id]);
      await tool([...adbOn(device), "shell", ...start.split(" ")]);
    }),
  );
  // Gradle skips a device that's too old for the app.
  const failed = started.find((each) => each.status === "rejected");
  if (failed && !started.some((each) => each.status === "fulfilled")) throw failed.reason;
}

/** Gives each Android device a socket that reaches this port, as it comes: the app's side of adb reverse. */
export function reachAndroid(name: string, port: number) {
  let command: string;
  try {
    command = adb();
  } catch {
    return;
  }
  let child: ChildProcess | undefined;
  let stopping = false;
  process.on("exit", () => {
    stopping = true;
    child?.kill();
  });
  const reach = (device: string) =>
    void run([command, "-s", device, "reverse", `localabstract:tscore-dev-${name}`, `tcp:${port}`]);
  // adb's server drops every reverse when it restarts, which ends track-devices: track again, reaching each device anew.
  function track() {
    let reached = new Set<string>();
    let received = "";
    // Each change is the whole list, after its length in hex.
    function read(data: string) {
      received += data;
      while (received.length >= 4) {
        const end = 4 + Number.parseInt(received.slice(0, 4), 16);
        if (received.length < end) break;
        const now = new Set(devicesIn(received.slice(4, end)));
        received = received.slice(end);
        for (const device of now) if (!reached.has(device)) reach(device);
        reached = now;
      }
    }
    child = spawn(command, ["track-devices"], { stdio: ["ignore", "pipe", "ignore"] });
    child.on("error", () => {});
    child.on("close", () => {
      if (!stopping) setTimeout(track, 2000).unref();
    });
    child.stdout!.setEncoding("utf8").on("data", read);
  }
  track();
}

/** Starts the last emulator Android Studio made, and waits for it to boot. */
export async function startEmulator() {
  const emulator =
    which("emulator") ??
    which("emulator", join(androidSdk(), "emulator")) ??
    fail("no Android device is connected, and there's no emulator to start", "app");
  const avd = (await run([emulator, "-list-avds"])).stdout.trim().split("\n").at(-1);
  if (!avd) return fail("no Android device is connected: start one in Android Studio", "app");
  console.log(`Starting ${avd}`);
  spawn(emulator, ["-avd", avd], { detached: true, stdio: "ignore" }).unref();
  for (let waited = 0; waited < 180; waited++) {
    await sleep(1000);
    const [device] = await androidDevices();
    if (!device) continue;
    const { stdout } = await run([...adbOn(device), "shell", "getprop", "sys.boot_completed"]);
    if (stdout.trim() === "1") return;
  }
  fail(`${avd} hasn't started in 3 minutes`, "app");
}
