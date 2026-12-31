// Gets this system ready to run an Android emulator: installs the SDK's command-line tools, platform tools, the emulator,
// a system image and the NDK where they're missing, and makes an emulator when there's none. The SDK's licenses are
// shown for the person to accept.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, homedir } from "node:os";
import { join } from "node:path";

import { fail } from "../errors.ts";
import { run, spawnable, which } from "../tools.ts";
import { androidNdk, androidSdk } from "./sdk.ts";

const repository = "https://dl.google.com/android/repository/";
const windows = process.platform === "win32";
const abi = arch() === "arm64" ? "arm64-v8a" : "x86_64";

/** The emulator to start: the one made last, after installing what's missing. */
export async function emulatorToStart(): Promise<{ emulator: string; avd: string }> {
  const sdk = androidSdk();
  const emulator = emulatorIn(sdk);
  const avd = emulator && (await avds(emulator)).at(-1);
  if (emulator && avd && existsSync(adbIn(sdk))) return { emulator, avd };
  console.log(`Setting up the Android SDK in ${sdk}`);
  const manager = await sdkManager(sdk);
  await acceptLicenses(manager, sdk);
  const listed = (await run([manager, `--sdk_root=${sdk}`, "--list"], { env: javaEnv(sdk) }))
    .stdout;
  const image = newest(listed, new RegExp(`system-images;android-(\\d+);google_apis;${abi}`, "g"));
  if (!image) return fail(`the SDK has no Google APIs system image for ${abi}`, "app");
  const missing = [
    !existsSync(adbIn(sdk)) && "platform-tools",
    !emulatorIn(sdk) && "emulator",
    !existsSync(join(sdk, ...image.split(";"))) && image,
    !androidNdk() && newest(listed, /ndk;(\d+\.\d+\.\d+)(?=\s)/g),
  ].filter((each): each is string => typeof each === "string");
  if (missing.length > 0) await interactive(manager, sdk, missing);
  const installed = emulatorIn(sdk) ?? fail(`the emulator didn't install into ${sdk}`, "app");
  return { emulator: installed, avd: avd ?? (await makeAvd(sdk, image)) };
}

const emulatorIn = (sdk: string) => which("emulator") ?? which("emulator", join(sdk, "emulator"));
const adbIn = (sdk: string) => join(sdk, "platform-tools", windows ? "adb.exe" : "adb");

async function avds(emulator: string) {
  return (await run([emulator, "-list-avds"])).stdout
    .split("\n")
    .filter((line) => /^\w/.test(line));
}

/** sdkmanager, from the SDK or else downloaded into it. */
async function sdkManager(sdk: string): Promise<string> {
  const name = windows ? "sdkmanager.bat" : "sdkmanager";
  const installed = join(sdk, "cmdline-tools", "latest", "bin", name);
  if (existsSync(installed)) return installed;
  const onPath = which("sdkmanager");
  if (onPath) return onPath;
  console.log("Downloading the Android SDK's command-line tools");
  const host = windows ? "windows" : process.platform === "darwin" ? "macosx" : "linux";
  const xml = await (await fetch(`${repository}repository2-3.xml`)).text();
  const latest =
    /<remotePackage path="cmdline-tools;latest">([\s\S]*?)<\/remotePackage>/.exec(xml)?.[1] ?? "";
  const cpu = arch() === "arm64" ? "aarch64" : "x64";
  const archives = [...latest.matchAll(/<archive>([\s\S]*?)<\/archive>/g)]
    .map(([, archive]) => archive!)
    .filter((archive) => archive.includes(`<host-os>${host}</host-os>`));
  const archive =
    archives.find((each) => each.includes(`<host-arch>${cpu}</host-arch>`)) ??
    archives.find((each) => !each.includes("<host-arch>"));
  const file = archive?.match(/<url>([^<]+)<\/url>/)?.[1];
  const sha1 = archive?.match(/<checksum type="sha1">(\w+)<\/checksum>/)?.[1];
  if (!file) return fail("Google's SDK list has no command-line tools for this system", "app");
  // Beside where it goes, as moving it from another disk would fail.
  mkdirSync(join(sdk, "cmdline-tools"), { recursive: true });
  const temporary = mkdtempSync(join(sdk, "cmdline-tools", ".download-"));
  try {
    const zip = join(temporary, file);
    const response = await fetch(repository + file);
    if (!response.ok) fail(`couldn't download ${file}: ${response.status}`, "app");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha1 && createHash("sha1").update(bytes).digest("hex") !== sha1)
      fail(`${file} didn't match the checksum Google lists for it`, "app");
    writeFileSync(zip, bytes);
    const unzipped = windows
      ? await run(["tar", "-xf", zip, "-C", temporary])
      : await run(["unzip", "-q", zip, "-d", temporary]);
    if (unzipped.code !== 0) fail(`couldn't unzip ${file}: ${unzipped.output}`, "app");
    renameSync(join(temporary, "cmdline-tools"), join(sdk, "cmdline-tools", "latest"));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  return installed;
}

/** The SDK's licenses, for the person to read and accept in the terminal, unless they already have. */
async function acceptLicenses(manager: string, sdk: string) {
  if (existsSync(join(sdk, "licenses", "android-sdk-license"))) return;
  if (!process.stdin.isTTY)
    fail(`the Android SDK's licenses aren't accepted: run ${manager} --licenses once`, "app");
  console.log("The Android SDK's licenses need your answer before it installs:");
  await interactive(manager, sdk, ["--licenses"]);
  if (!existsSync(join(sdk, "licenses", "android-sdk-license")))
    fail("the Android SDK's license wasn't accepted, so nothing was installed", "app");
}

/** The highest version a pattern's first group finds in sdkmanager's list, as the package it names. */
function newest(list: string, pattern: RegExp): string | undefined {
  const found = [...list.matchAll(pattern)].map((match) => [match[0], match[1]!] as const);
  return found.sort(([, a], [, b]) => a.localeCompare(b, undefined, { numeric: true })).at(-1)?.[0];
}

/** Makes an emulator of the newest Pixel on the system image. */
async function makeAvd(sdk: string, image: string): Promise<string> {
  const manager = join(
    sdk,
    "cmdline-tools",
    "latest",
    "bin",
    windows ? "avdmanager.bat" : "avdmanager",
  );
  const avdmanager = existsSync(manager) ? manager : (which("avdmanager") ?? manager);
  const devices = (await run([avdmanager, "list", "device", "-c"], { env: javaEnv(sdk) })).stdout;
  const pixel = newest(devices, /^pixel_(\d+)$/gm) ?? "pixel";
  const name = "tscore";
  console.log(`Making the emulator ${name}, a ${pixel} on ${image}`);
  const made = await new Promise<number>((resolve, reject) => {
    const { file, args, verbatim } = spawnable([
      avdmanager,
      "create",
      "avd",
      "-n",
      name,
      "-k",
      image,
      "-d",
      pixel,
    ]);
    const child = spawn(file, args, {
      env: javaEnv(sdk),
      windowsVerbatimArguments: verbatim,
      stdio: ["pipe", "inherit", "inherit"],
    });
    // It asks whether to make a custom hardware profile.
    child.stdin.end("no\n");
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
  if (made !== 0) fail(`avdmanager couldn't make the emulator ${name}`, "app");
  return name;
}

/** Runs sdkmanager in the terminal, for its progress and its questions. */
async function interactive(manager: string, sdk: string, args: string[]) {
  const code = await new Promise<number>((resolve, reject) => {
    const { file, args: spawned, verbatim } = spawnable([manager, `--sdk_root=${sdk}`, ...args]);
    const child = spawn(file, spawned, {
      env: javaEnv(sdk),
      windowsVerbatimArguments: verbatim,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (exit) => resolve(exit ?? 1));
  });
  if (code !== 0) fail(`sdkmanager ${args.join(" ")} failed`, "app");
}

/** The SDK's tools run on Java: JAVA_HOME, or Android Studio's own when there's no other. */
function javaEnv(sdk: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ANDROID_HOME: sdk };
  if (env.JAVA_HOME) return env;
  const studio = [
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
    join(homedir(), "Applications", "Android Studio.app", "Contents", "jbr", "Contents", "Home"),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Android", "Android Studio", "jbr"),
    "/opt/android-studio/jbr",
  ].find((home) => existsSync(join(home, "bin", windows ? "java.exe" : "java")));
  if (studio) return { ...env, JAVA_HOME: studio };
  if (!which("java") || !javaWorks())
    fail(
      "the Android SDK's tools need Java: install a JDK, or Android Studio, which has one",
      "app",
    );
  return env;
}

/** macOS has a java on PATH that only says to install one. */
const javaWorks = () =>
  process.platform !== "darwin" ||
  spawnSync("/usr/libexec/java_home", { stdio: "ignore" }).status === 0;
