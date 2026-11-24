#!/usr/bin/env node
// `npm create tscore my-app`: one TypeScript core in core/, with native apps for the platforms picked.
// `npm create tscore my-app --platforms iphone,android --id com.example.myapp` asks nothing, for agents and CI.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { cancel, intro, isCancel, log, multiselect, note, outro, text } from "@clack/prompts";

const PLATFORMS = {
  iphone: "iPhone",
  ipad: "iPad",
  mac: "Mac",
  android: "Android",
  windows: "Windows",
  linux: "Linux",
} as const;
type Platform = keyof typeof PLATFORMS;
const ALL = Object.keys(PLATFORMS) as Platform[];
const APPLE: Platform[] = ["iphone", "ipad", "mac"];
const FOLDERS = ["apple", "android", "windows", "linux"];

/** The package manager that ran create: npm, pnpm, yarn or bun. */
const manager =
  /^(npm|pnpm|yarn|bun)\//.exec(process.env.npm_config_user_agent ?? "")?.[1] ?? "npm";
const runs = { npm: "npx", pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" }[manager];

const usage = `${manager} create tscore [name] [--platforms <list>] [--id <id>] [--no-install]

  --platforms  ${ALL.join(", ")} or all, comma-separated (asks, or all when it can't)
  --id         the app's reverse domain name, like com.example.myapp
  --no-install skip ${manager} install`;

const starter = fileURLToPath(new URL("../starter", import.meta.url));
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

/** What builds and IDEs leave in the starter, which a new app doesn't start with. */
const BUILT = new Set([
  "node_modules",
  ".tscore",
  "build",
  ".build",
  ".gradle",
  ".kotlin",
  ".idea",
  ".vs",
  ".swiftpm",
  "target",
  "obj",
  "bin",
  "Generated",
  "xcuserdata",
  "DerivedData",
  "local.properties",
  ".DS_Store",
]);

/** Names a JVM package segment can't take, as the Android app's package comes from the id. */
const KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
  "abstract",
  "boolean",
  "byte",
  "case",
  "catch",
  "char",
  "const",
  "default",
  "double",
  "enum",
  "extends",
  "final",
  "finally",
  "float",
  "goto",
  "implements",
  "import",
  "instanceof",
  "int",
  "long",
  "native",
  "new",
  "private",
  "protected",
  "public",
  "short",
  "static",
  "switch",
  "synchronized",
  "throws",
  "transient",
  "void",
  "volatile",
]);

const stop = (message: string): never => {
  log.error(message);
  process.exit(1);
};

const asked = <T>(answer: T): Exclude<T, symbol> => {
  if (isCancel(answer)) {
    cancel("Nothing was made.");
    process.exit(0);
  }
  return answer as Exclude<T, symbol>;
};

const listed = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const quoted = (path: string) => (/[\s"'$&()]/.test(path) ? `"${path}"` : path);

/** The project with its one Apple target set up for just these devices, native SwiftUI on each. */
function withAppleDevices(pbxproj: string, devices: Platform[]): string {
  const ios = devices.filter((device) => device === "iphone" || device === "ipad");
  const platforms = [
    ios.length > 0 && "iphoneos iphonesimulator",
    devices.includes("mac") && "macosx",
  ]
    .filter(Boolean)
    .join(" ");
  const family = ios.map((device) => (device === "iphone" ? "1" : "2")).join(",");
  const set = pbxproj.replaceAll(
    /SUPPORTED_PLATFORMS = [^;]*;/g,
    `SUPPORTED_PLATFORMS = "${platforms}";`,
  );
  return family
    ? set.replaceAll(/TARGETED_DEVICE_FAMILY = [^;]*;/g, `TARGETED_DEVICE_FAMILY = "${family}";`)
    : set.replaceAll(/^[ \t]*TARGETED_DEVICE_FAMILY = [^;]*;\n/gm, "");
}

/** Renames hello to the new app in every file and path outside core/, which keeps its own words. */
function rename(dir: string, names: { name: string; pascal: string; id: string }) {
  const { name, pascal, id } = names;
  const words: Record<string, string> = {
    "dev.tscore.Hello": `${id.slice(0, id.lastIndexOf(".") + 1)}${pascal}`,
    "dev.tscore.hello": id,
    "dev/tscore/hello": id.replaceAll(".", "/"),
    Hello: pascal,
    hello: name,
  };
  // One pass, so a new name that contains hello isn't renamed again.
  const swap = (text: string) =>
    text.replace(
      /dev\.tscore\.Hello|dev\.tscore\.hello|dev\/tscore\/hello|Hello|hello/g,
      (word) => words[word]!,
    );
  const visit = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const from = join(path, entry.name);
      if (entry.isDirectory()) visit(from);
      else if (!/\.(jar|png|jpg|ico|webp)$/.test(entry.name)) {
        const before = readFileSync(from, "utf8");
        const after = swap(before);
        if (after !== before) writeFileSync(from, after);
      }
    }
  };
  for (const folder of FOLDERS.filter((folder) => existsSync(join(dir, folder))))
    visit(join(dir, folder));
  const kotlin = join(dir, "android", "app", "src", "main", "kotlin");
  if (existsSync(join(kotlin, "dev", "tscore", "hello"))) {
    const moving = join(kotlin, ".moving");
    renameSync(join(kotlin, "dev", "tscore", "hello"), moving);
    rmSync(join(kotlin, "dev"), { recursive: true });
    const to = join(kotlin, ...id.split("."));
    mkdirSync(dirname(to), { recursive: true });
    renameSync(moving, to);
  }
  const paths = (path: string): string[] =>
    readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? [...paths(join(path, entry.name)), join(path, entry.name)]
        : [join(path, entry.name)],
    );
  for (const path of paths(dir).filter((path) => basename(path).includes("Hello")))
    renameSync(path, join(dirname(path), basename(path).replaceAll("Hello", pascal)));
}

function flags(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      allowNegative: true,
      options: {
        platforms: { type: "string" },
        id: { type: "string" },
        install: { type: "boolean", default: true },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return stop(`${(error as Error).message.split(". ")[0]}.\n\n${usage}`);
  }
}

async function create(argv: string[]) {
  const { values, positionals } = flags(argv);
  if (values.help) return console.log(usage);
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  intro("Create an app on one TypeScript core");

  const named =
    positionals[0] ??
    (interactive
      ? asked(
          await text({
            message: "What's the project called?",
            placeholder: "my-app",
            defaultValue: "my-app",
          }),
        )
      : "my-app");
  const dir = resolve(named);
  const folder = basename(dir).toLowerCase();
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(folder))
    stop(
      `Name it with a letter, then letters and digits, with single dashes between words, not ${basename(dir)}.`,
    );
  if (folder === "tscore" || folder === "create-tscore")
    stop(`${folder} is tscore's own name, which the app depends on. Pick another name.`);
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length > 0))
    stop(`${named} already has files in it. Pick another name.`);
  const name = folder.replaceAll("-", "_");
  const pascal = name.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase());
  const suggested = `com.example.${name.replaceAll("_", "")}`;
  const id = values.id ?? (KEYWORDS.has(name.replaceAll("_", "")) ? `${suggested}app` : suggested);
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id))
    stop(`--id ${id} isn't a reverse domain name like ${suggested}.`);
  const reserved = id.split(".").filter((part) => KEYWORDS.has(part));
  if (reserved.length > 0)
    stop(
      `--id ${id} can't name the Android package: ${listed(reserved)} is a Kotlin or Java keyword.`,
    );

  const flag = values.platforms
    ?.split(",")
    .map((platform) => platform.trim())
    .filter(Boolean);
  const unknown =
    flag?.filter((platform) => platform !== "all" && !ALL.includes(platform as Platform)) ?? [];
  if (unknown.length > 0)
    stop(`There's no ${listed(unknown)} platform. Pick from ${ALL.join(", ")}, or all.`);
  if (flag?.length === 0) stop(`--platforms needs at least one of ${ALL.join(", ")}, or all.`);
  const picks: Platform[] = flag
    ? flag.includes("all")
      ? ALL
      : ALL.filter((platform) => flag.includes(platform))
    : interactive
      ? asked(
          await multiselect({
            message: "Which platforms?",
            options: ALL.map((platform) => ({ value: platform, label: PLATFORMS[platform] })),
            initialValues: ["iphone", "android"] as Platform[],
            required: true,
          }),
        )
      : ALL;

  const folders = new Set<string>(
    picks.map((platform) => (APPLE.includes(platform) ? "apple" : platform)),
  );
  const skipped = (path: string) =>
    BUILT.has(basename(path)) ||
    (dirname(path) === starter && FOLDERS.includes(basename(path)) && !folders.has(basename(path)));
  cpSync(starter, dir, { recursive: true, filter: (path) => !skipped(path) });
  rename(dir, { name, pascal, id });
  const pbxproj = join(dir, "apple", `${pascal}.xcodeproj`, "project.pbxproj");
  if (existsSync(pbxproj))
    writeFileSync(pbxproj, withAppleDevices(readFileSync(pbxproj, "utf8"), picks));
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<
    string,
    unknown
  > & { dependencies: Record<string, string> };
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ ...manifest, name: folder, dependencies: { ...manifest.dependencies, tscore: `npm:create-tscore@^${version}` } }, null, 2)}\n`,
  );
  writeFileSync(
    join(dir, ".gitignore"),
    "node_modules/\n.tscore/\n.env*\n.DS_Store\nGenerated/\nxcuserdata/\nbuild/\n.gradle/\n.kotlin/\nlocal.properties\ntarget/\nbin/\nobj/\n",
  );
  log.success(`Made ${named} for ${listed(picks.map((platform) => PLATFORMS[platform]))}`);

  if (values.install) {
    log.step(`Installing with ${manager}`);
    if (
      spawnSync(manager, ["install"], {
        cwd: dir,
        stdio: "inherit",
        shell: process.platform === "win32",
      }).status !== 0
    )
      stop(`${manager} install failed. Run it in ${named} once that's fixed.`);
  }
  const near = relative(process.cwd(), dir) || ".";
  const where = near.length <= dir.length ? near : dir;
  const keys = [
    picks.some((platform) => platform === "iphone" || platform === "ipad") && "i (iOS)",
    picks.includes("mac") && "m (Mac)",
    folders.has("android") && "a (Android)",
  ].filter((key) => key !== false);
  const open = [
    folders.has("windows") && `start windows/${pascal}/${pascal}.csproj  (on Windows)`,
    folders.has("linux") && "cargo run --manifest-path linux/Cargo.toml  (on Linux)",
  ].filter(Boolean);
  note(
    [
      `cd ${quoted(where)}`,
      ...(values.install ? [] : [`${manager} install`]),
      `${manager} run dev`.padEnd(20) +
        (keys.length > 0 ? `press ${keys.join(" or ")}` : "runs the core for the app"),
      ...open,
      `${manager} run test`.padEnd(20) + "the core's tests, in Vitest",
      ...(existsSync(join(homedir(), ".tscore", "scriptc-0.4.16", "built"))
        ? []
        : [`${runs} tscore setup`.padEnd(20) + "once, before a device or release build"]),
    ].join("\n"),
    "Next",
  );
  outro("The core is in core/index.ts.");
}

await create(process.argv.slice(2)).catch((error: unknown) =>
  stop(error instanceof Error ? error.message : String(error)),
);
