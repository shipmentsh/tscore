// Runs the kitchen core under a native host: builds the core for this machine, writes the host's API for it, and runs
// the check program, which drives every kind of export end to end. node test/native.ts apple|linux|android|csharp
// (linux runs in a container when this machine isn't Linux; see linux.ts.)
// (csharp runs the C# host against the core's DLL on Windows, and on a Mac against the core built as a dylib with the
// DLL's two exports.)
// With --dev, tscore dev runs the core in Node, and the host is built with a stand-in.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { adb as findAdb } from "../cli/android/adb.ts";
import { loadProject } from "../cli/build/project.ts";
import { devPort, runningDev } from "../cli/dev/reach.ts";
import { dllFile } from "../cli/generate/turns.ts";
import { run as runTool, which } from "../cli/tools.ts";
import { startUsbmuxd } from "./cable.ts";
import { inLinux } from "./linux.ts";

const kitchen = join(import.meta.dirname, "kitchen");
const tscore = [process.execPath, join(import.meta.dirname, "..", "cli", "index.ts")];

async function run(command: string[], cwd = kitchen): Promise<string> {
  const { code, output, stdout } = await runTool(command, { cwd });
  if (code !== 0) throw new Error(`${command.join(" ")} failed:\n${output}`);
  return stdout;
}

function fail(message: string): never {
  throw new Error(message);
}

/** Waits until a running program has printed the text, so a check asks its core only once it has stopped writing. It
 * keeps reading after that: a closed pipe would end the program at its next print. */
function printed(stdout: Readable, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let out = "";
    stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (!out.includes(text) && (out += chunk.replaceAll("\r\n", "\n")).includes(text)) resolve();
    });
    stdout.on("end", () =>
      reject(new Error(`the check ended before printing ${JSON.stringify(text)}:\n${out}`)),
    );
  });
}

/** Runs the check again and leaves it running, to ask its core with tscore state and tscore call from outside. */
async function checkControl(check: string[], flags: string[], env: NodeJS.ProcessEnv = {}) {
  const app =
    check.length > 0
      ? spawn(check[0]!, check.slice(1), {
          cwd: kitchen,
          detached: true,
          env: { ...process.env, ...env },
          stdio: ["ignore", "pipe", "ignore"],
        })
      : null;
  try {
    if (app)
      await Promise.race([
        printed(app.stdout, "done\n"),
        once(app, "exit").then(([code]) =>
          fail(`the check exited with ${code} before printing done`),
        ),
      ]);
    let state = "";
    for (let tries = 0; tries < 40 && !state.includes('"kept"'); tries++) {
      await sleep(500);
      state = await run([...tscore, "state", ...flags]).catch(() => "");
    }
    const dump = JSON.parse(state) as {
      values: { notes: { title: string }[]; token: string };
      kept: string[];
    };
    if (dump.kept[0] !== "notes" || dump.values.token !== "(private)")
      throw new Error(`tscore state:\n${state}`);
    const added = JSON.parse(
      await run([...tscore, "call", "addNote", '["from the CLI"]', ...flags]),
    ) as { title: string };
    const count = JSON.parse(await run([...tscore, "state", "count", ...flags])) as number;
    if (added.title !== "from the CLI" || count !== dump.values.notes.length + 1)
      throw new Error(`tscore call added ${JSON.stringify(added)}, count ${count}`);
    console.log(`ok: tscore state and tscore call reach the running app (${count} notes)`);
    if (devProcess) await checkReload(devProcess, count, flags);
    if (env.TSCORE_CABLE) await checkLocalhost();
  } finally {
    // The whole group: dbus-run-session leaves its app and its daemon, which holds the pipe.
    if (app?.pid && app.exitCode === null) {
      if (process.platform === "win32")
        spawnSync("taskkill", ["/T", "/F", "/PID", String(app.pid)]);
      else process.kill(-app.pid);
    }
    app?.stdout.destroy();
  }
}

/** Saves the core while the app runs: its state values stay, and the call marked replay is made again. */
async function checkReload(dev: ReturnType<typeof spawn>, count: number, flags: string[]) {
  const reloaded = printed(dev.stdout!, "Reloaded");
  utimesSync(join(kitchen, "core", "index.ts"), new Date(), new Date());
  await reloaded;
  const kept = JSON.parse(await run([...tscore, "state", "count", ...flags])) as number;
  const opened = JSON.parse(await run([...tscore, "call", "openedAs", ...flags])) as string;
  if (kept !== count || opened !== "kitchen")
    throw new Error(`after a reload, count was ${kept} and openedAs ${JSON.stringify(opened)}`);
  console.log("ok: a save reloads the running app, keeping its values and opening it again");
}

/** A phone's localhost is the Mac's: this server is on ::1, so only the cable gets a request for 127.0.0.1 to it. */
async function checkLocalhost() {
  const server = createServer((_, response) => response.end("x".repeat(1000000)));
  await once(server.listen(47813, "::1"), "listening");
  const reached = await Promise.all(
    Array.from({ length: 5 }, () =>
      run([...tscore, "call", "reach", '["http://127.0.0.1:47813/"]']),
    ),
  );
  const bodies = await Promise.all(
    Array.from({ length: 10 }, async () =>
      (await fetch("http://127.0.0.1:47813/", { headers: { connection: "close" } })).text(),
    ),
  );
  server.close();
  if (bodies.some((body) => body.length !== 1000000))
    throw new Error(`localhost over the cable gave ${bodies.map((body) => body.length).join(" ")}`);
  if (reached.some((each) => JSON.parse(each) !== "sent"))
    throw new Error(`localhost over the cable: ${reached.join(" ")}`);
  console.log("ok: a phone on a cable reaches the Mac's localhost");
}

/** Starts tscore dev in the kitchen, and waits until the hosts can find it. */
async function startDev() {
  const child = spawn(tscore[0]!, [tscore[1]!, "dev"], {
    cwd: kitchen,
    env: {
      ...process.env,
      ...(usbmuxd ? { USBMUXD_SOCKET_ADDRESS: `UNIX:${usbmuxd.address}` } : {}),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  for (let tries = 0; !runningDev({ root: kitchen }); tries++) {
    if (tries > 100) fail("tscore dev didn't start");
    await sleep(100);
  }
  return child;
}

const [platform = "apple", ...options] = process.argv.slice(2);
if (platform === "linux" && process.platform !== "linux")
  process.exit(await inLinux(["packages/tscore/test/native.ts", ...process.argv.slice(2)]));
const folders: string[] = [];
/** A new empty folder for a check's storage, removed at the end. */
const fresh = () => {
  const folder = mkdtempSync(join(tmpdir(), "tscore-kitchen-"));
  folders.push(folder);
  return folder;
};
const storage = fresh();
const cablePort = 47814;
const usbmuxd =
  platform === "apple"
    ? await startUsbmuxd(storage, devPort(loadProject(kitchen, undefined).name), cablePort)
    : undefined;
const devProcess = options.includes("--dev") ? await startDev() : undefined;
try {
  if (platform === "apple") {
    await run([
      ...tscore,
      "build",
      "--target",
      "macos",
      "--swift",
      join(kitchen, "apple", "Sources", "Kitchen"),
    ]);
    // SwiftPM doesn't see the core change.
    rmSync(join(kitchen, "apple", ".build", "debug", "Check"), { force: true });
    await run(["swift", "build", "--package-path", "apple"]);
    process.stdout.write(await run(["apple/.build/debug/Check", storage]));
    const again = await run(["apple/.build/debug/Check", storage, "again"]);
    if (!again.includes("kept at start: 2"))
      throw new Error(`the kept notes weren't read on the next start:\n${again}`);
    console.log("ok: kept values are read at the next start");
    await checkControl(["apple/.build/debug/Check", fresh(), "linger"], []);
    if (devProcess) {
      await checkControl(["apple/.build/debug/Check", fresh(), "linger"], [], {
        TSCORE_CABLE: String(cablePort),
      });
      if (usbmuxd!.connections() < 3) fail("the app didn't connect over the cable");
    }
  } else if (platform === "linux") {
    await run(["cargo", "build", "-q"], join(kitchen, "linux"));
    const check = ["dbus-run-session", "--", "linux/target/debug/kitchen-check", storage];
    process.stdout.write(await run(check));
    if (!(await run([...check, "again"])).includes("kept at start: 2"))
      throw new Error("the kept notes weren't read on the next start");
    console.log("ok: kept values are read at the next start");
    await checkControl(
      ["dbus-run-session", "--", "linux/target/debug/kitchen-check", fresh(), "linger"],
      [],
    );
  } else if (platform === "csharp") {
    const out = join(kitchen, ".tscore", "csharp");
    const api = ["--csharp", out, "--namespace", "Kitchen"];
    if (process.platform === "win32")
      await run([...tscore, "build", "--target", "windows", ...api, "--dll", out]);
    else {
      await run([...tscore, "build", "--target", "macos", ...api]);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "kitchen_dll.c"), dllFile("kitchen"));
      await run([
        "clang",
        "-shared",
        "-I",
        ".tscore/include/KitchenCoreC",
        join(out, "kitchen_dll.c"),
        "-Wl,-force_load,.tscore/macos-dev/libkitchen.a",
        "-lc++",
        "-o",
        join(out, "libkitchen.dylib"),
      ]);
    }
    const dotnet = which("dotnet") ?? join(process.env.HOME!, ".dotnet", "dotnet");
    await run([dotnet, "build", "-v", "q", "-nologo", "-p:EnableWindowsTargeting=true", "csharp"]);
    const program = `csharp/bin/Debug/net11.0${process.platform === "win32" ? "-windows10.0.19041.0" : ""}/Check.dll`;
    const check = [dotnet, program, storage];
    process.stdout.write(await run(check));
    if (!(await run([...check, "again"])).includes("kept at start: 2"))
      throw new Error("the kept notes weren't read on the next start");
    console.log("ok: kept values are read at the next start");
    await checkControl([dotnet, program, fresh(), "linger"], []);
  } else if (platform === "android") {
    const adb = findAdb();
    // As tscore dev builds it, with --dev.
    const swap = devProcess ? ["-Ptscore.swap=true"] : [];
    const gradlew = join(
      kitchen,
      "android",
      process.platform === "win32" ? "gradlew.bat" : "gradlew",
    );
    await run([gradlew, "-q", ...swap, "assembleDebug"], join(kitchen, "android"));
    await run([adb, "install", "-r", "android/app/build/outputs/apk/debug/app-debug.apk"]);
    const log = async (extra: string[]) => {
      await run([adb, "logcat", "-c"]);
      await run([
        adb,
        "shell",
        "am",
        "start",
        "-S",
        "-W",
        "-n",
        "dev.tscore.kitchen/.CheckActivity",
        ...extra,
      ]);
      for (let tries = 0; tries < 60; tries++) {
        const lines = (await run([adb, "logcat", "-d", "-s", "kitchen-check:I"]))
          .split("\n")
          .map((line) => line.replace(/^.*kitchen-check: /, ""))
          .filter((line) => line && !line.startsWith("-----"));
        if (lines.some((line) => line === "done" || line.startsWith("FAILED")))
          return lines.join("\n");
        await sleep(500);
      }
      throw new Error("the check didn't finish within 30 s");
    };
    const first = await log([]);
    console.log(first);
    if (first.includes("FAILED")) throw new Error("the Kotlin check failed");
    if (!(await log(["--ez", "again", "true"])).includes("kept at start: 2"))
      throw new Error("the kept notes weren't read on the next start");
    console.log("ok: kept values are read at the next start");
    await checkControl([], ["--android"]);
  } else throw new Error(`no check for ${platform} yet`);
} finally {
  devProcess?.kill();
  usbmuxd?.close();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
