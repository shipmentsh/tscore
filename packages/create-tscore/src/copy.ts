import { manager, runs, script } from "./manager.ts";

const platforms = {
  web: "Web",
  iphone: "iPhone",
  android: "Android",
  ipad: "iPad",
  mac: "Mac",
  windows: "Windows",
  linux: "Linux",
};
const names = Object.keys(platforms).join(", ");

/** "a", "a and b", "a, b and c". */
export const listed = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** A command and what it does, lined up. */
const line = (command: string, what: string) => `${command.padEnd(22)}  ${what}`;

/** Everything it says: the steps in order, then --help, then what goes wrong. */
export const copy = {
  intro: "Let's make an app with TScore",
  folder: { message: "What's the project called?", fallback: "my-app" },
  whichPlatforms: "Which platforms?",
  platforms,
  made: (folder: string, picked: string) => `Made ${folder} for ${picked}`,
  installing: `Installing with ${manager}`,
  compiler: "Getting tscore's compiler",
  noCompiler:
    "tscore's compiler didn't download, or has no prebuilt build for this system: run tscore setup, below.",
  next: {
    title: "Next",
    keys: { ios: "i (iOS)", mac: "m (Mac)", android: "a (Android)" },
    dev: (keys: string[]) =>
      line(
        script("dev"),
        keys.length > 0 ? `press ${keys.join(" or ")}` : "runs the core for the app",
      ),
    windows: (app: string) => `start windows/${app}/${app}.csproj  (on Windows)`,
    linux: "cargo run --manifest-path linux/Cargo.toml  (on Linux)",
    web: line(`cd web && ${script("dev")}`, "the web app, in your browser"),
    test: line(script("test"), "the core's tests, in Vitest"),
    setup: line(
      `${runs} tscore setup`,
      "once, before a device or release build: builds the compiler",
    ),
  },
  outro: "The core is in core/index.ts.",
  cancelled: "Nothing was made.",

  help: `Usage: ${manager} create tscore [name]${manager === "npm" ? " --" : ""} [options]

Makes an app with TScore. In a terminal it asks for what's left out.

  --platforms  ${names} or all, comma-separated
  --id         The app's reverse domain name, like com.example.myapp
  --no-install Leaves out installing its packages
`,

  errors: {
    option: (error: string) => `${error.split(". ")[0]}.\n\n${copy.help}`,
    name: (name: string) =>
      `Name it with a letter, then letters and digits, with single dashes between words, not ${name}.`,
    ownName: (name: string) =>
      `${name} is tscore's own name, which the app depends on. Pick another name.`,
    reservedName: (name: string) =>
      `${name} is a Rust keyword, so the Linux app can't be named after it. Pick another name.`,
    notEmpty: (folder: string) => `${folder} already has files in it. Pick another name.`,
    id: (id: string, suggested: string) =>
      `--id ${id} isn't a reverse domain name like ${suggested}.`,
    keywordId: (id: string, reserved: string[]) =>
      `--id ${id} can't name the Android package: ${listed(reserved)} is a Kotlin or Java keyword.`,
    unknownPlatforms: (unknown: string[]) =>
      `There's no ${listed(unknown)} platform. Pick from ${names}, or all.`,
    noPlatforms: `--platforms needs at least one of ${names}, or all.`,
    install: (folder: string) =>
      `${manager} install failed. Run it in ${folder} once that's fixed.`,
  },
};
