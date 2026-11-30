// Saves native UI while tscore dev runs, and checks what the running app shows: node test/swap.ts mac|ios|android
// The app is the starter with a screen of its own and a second module: a Swift package, or a Gradle library that uses a
// plain Java one. Its views say what they draw through the core, whose log tscore dev prints.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { adb } from "../cli/android/adb.ts";
import { run as runTool } from "../cli/tools.ts";

const platform = process.argv[2] ?? "mac";
const android = platform === "android";
const tscore = join(import.meta.dirname, "..");
const root = join(import.meta.dirname, "build", `swap-${android ? "android" : "apple"}`);
const id = "dev.tscore.swaps";
/** A swap takes half a second here; a build on a fresh machine takes minutes. */
const swapWithin = 60000;
const buildWithin = 900000;

const core = `export async function seen(text: string): Promise<void> {
  console.log(\`seen \${text}\`);
}
`;

const swiftApp = `import Kit
import SwiftUI

struct ContentView: View {
  @Environment(HelloCore.self) private var core
  @State private var token = UUID().uuidString.prefix(8)

  var body: some View {
    VStack {
      Text(tell("app one"))
      KitView { text in _ = tell(text) }
    }
  }

  private func tell(_ text: String) -> String {
    let said = "\\(text) \\(token)"
    Task { try? await core.seen(text: said) }
    return text
  }
}

#Preview { ContentView().environment(HelloCore.preview()) }
`;

const swiftKit = `import SwiftUI

public struct KitView: View {
  let tell: (String) -> Void
  @State private var token = "kept"

  public init(tell: @escaping (String) -> Void) {
    self.tell = tell
  }

  public var body: some View {
    let said = label
    Text(said).onChange(of: said, initial: true) { tell("\\(said) \\(token)") }
  }

  private var label: String { "kit one" }
}
`;

const swiftPackage = `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Kit",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "Kit", targets: ["Kit"])],
  targets: [.target(name: "Kit")]
)
`;

const kotlinApp = `package dev.tscore.hello

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import dev.tscore.kit.KitView
import java.util.UUID
import kotlinx.coroutines.launch

@Composable
fun HelloScreen(core: HelloCore) {
  val token = remember { UUID.randomUUID().toString().take(8) }
  val scope = rememberCoroutineScope()
  fun tell(text: String): String {
    scope.launch { core.seen("$text $token") }
    return text
  }
  Column {
    Text(tell("app one"))
    KitView { tell(it) }
  }
}
`;

const kotlinKit = `package dev.tscore.kit

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import dev.tscore.words.Words

@Composable
fun KitView(tell: (String) -> Unit) {
  val token = remember { "kept" }
  val said = label()
  Text(said)
  SideEffect { tell("$said $token") }
}

private fun label() = Words.first() + " one"
`;

const kotlinKitBuild = `plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.plugin.compose")
}

android {
  namespace = "dev.tscore.kit"
  compileSdk = 37
  compileSdkMinor = 2
  defaultConfig { minSdk = 26 }
  buildFeatures { compose = true }
}

dependencies {
  implementation(project(":words"))
  implementation(platform("androidx.compose:compose-bom:2026.11.01"))
  implementation("androidx.compose.material3:material3")
}
`;

const javaWords = `package dev.tscore.words;

public class Words {
  public static String first() {
    return "kit";
  }
}
`;

const files = android
  ? {
      app: "android/app/src/main/kotlin/dev/tscore/hello/HelloScreen.kt",
      kit: "android/kit/src/main/kotlin/dev/tscore/kit/KitView.kt",
      words: "android/words/src/main/java/dev/tscore/words/Words.java",
      more: "android/app/src/main/kotlin/dev/tscore/hello/More.kt",
    }
  : {
      app: "apple/Hello/ContentView.swift",
      kit: "apple/Kit/Sources/Kit/KitView.swift",
      words: "",
      more: "apple/Hello/More.swift",
    };

function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function edit(path: string, ...changes: [from: string, to: string][]) {
  let text = readFileSync(join(root, path), "utf8");
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${path} has no ${JSON.stringify(from)}`);
    text = text.replaceAll(from, to);
  }
  write(path, text);
}

function makeApp() {
  const starter = join(tscore, "../../starters/basic");
  const skipped =
    /^(node_modules|windows|linux|\.tscore|core)$|(^|\/)(build|\.gradle|Generated|xcuserdata)$/;
  rmSync(root, { recursive: true, force: true });
  cpSync(starter, root, {
    recursive: true,
    filter: (path) => !skipped.test(relative(starter, path)),
  });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(tscore, join(root, "node_modules", "tscore"));
  write("core/index.ts", core);
  write(files.app, android ? kotlinApp : swiftApp);
  write(files.kit, android ? kotlinKit : swiftKit);
  if (android) {
    write("android/kit/build.gradle.kts", kotlinKitBuild);
    write("android/words/build.gradle.kts", "plugins { `java-library` }\n");
    write(files.words, javaWords);
    edit("android/settings.gradle.kts", ['include(":app", ', 'include(":app", ":kit", ":words", ']);
    edit(
      "android/app/build.gradle.kts",
      ["dependencies {\n", 'dependencies {\n  implementation(project(":kit"))\n'],
      [`applicationId = "dev.tscore.hello"`, `applicationId = "${id}"`],
    );
    return;
  }
  write("apple/Kit/Package.swift", swiftPackage);
  const ref = (number: string) => `7C0DE00000000000000000${number}`;
  edit(
    "apple/Hello.xcodeproj/project.pbxproj",
    ["PRODUCT_BUNDLE_IDENTIFIER = dev.tscore.hello;", `PRODUCT_BUNDLE_IDENTIFIER = ${id};`],
    [
      "/* End PBXBuildFile section */",
      `${ref("B2")} /* Kit in Frameworks */ = {isa = PBXBuildFile; productRef = ${ref("B7")} /* Kit */; };\n/* End PBXBuildFile section */`,
    ],
    [
      "/* TSCore in Frameworks */,",
      `/* TSCore in Frameworks */,\n${ref("B2")} /* Kit in Frameworks */,`,
    ],
    [
      '/* XCLocalSwiftPackageReference "../node_modules/tscore/hosts/swift" */,',
      `/* XCLocalSwiftPackageReference "../node_modules/tscore/hosts/swift" */,\n${ref("B6")} /* XCLocalSwiftPackageReference "Kit" */,`,
    ],
    [
      "/* End XCLocalSwiftPackageReference section */",
      `${ref("B6")} /* XCLocalSwiftPackageReference "Kit" */ = {isa = XCLocalSwiftPackageReference; relativePath = Kit; };\n/* End XCLocalSwiftPackageReference section */`,
    ],
    [
      "/* End XCSwiftPackageProductDependency section */",
      `${ref("B7")} /* Kit */ = {isa = XCSwiftPackageProductDependency; productName = Kit; };\n/* End XCSwiftPackageProductDependency section */`,
    ],
    ["17 /* TSCore */,", `17 /* TSCore */,\n${ref("B7")} /* Kit */,`],
  );
}

/** tscore dev, and what it has printed that no check has taken yet. */
class Dev {
  private output = "";
  private checked = "";
  readonly child: ChildProcess;

  constructor() {
    this.child = spawn(
      process.execPath,
      [join(tscore, "cli", "index.ts"), "dev", `--${platform}`],
      {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const stream of [this.child.stdout!, this.child.stderr!])
      stream.setEncoding("utf8").on("data", (text: string) => (this.output += text));
  }

  /** Waits for each of these in what's printed from here on, in any order, and gives what they matched. */
  async printed(what: string, within: number, ...patterns: RegExp[]): Promise<RegExpExecArray[]> {
    for (const until = Date.now() + within; Date.now() < until; await sleep(50)) {
      const found = patterns.map((pattern) => pattern.exec(this.output));
      if (!found.every((each) => each !== null)) continue;
      this.checked += this.output;
      this.output = "";
      console.log(`ok: ${what}`);
      return found;
    }
    throw new Error(
      `${what}: waited for ${patterns.join(" and ")} in\n${this.checked}-----\n${this.output}`,
    );
  }

  /** Fails if tscore dev has printed this. */
  none(pattern: RegExp) {
    if (pattern.test(this.output)) throw new Error(`printed ${pattern}:\n${this.output}`);
  }
}

async function run(...command: string[]) {
  const { code, output } = await runTool(command, { cwd: tscore });
  if (code !== 0) throw new Error(`${command.join(" ")} failed:\n${output}`);
  return output;
}

const swapped = /Swapped on .* in \d+ ms/;
const opened = /Opened on .* in/;

async function check(dev: Dev) {
  const [first] = await dev.printed(
    "the app opens",
    buildWithin,
    /seen app one (\S+)/,
    /seen kit one kept/,
    opened,
  );
  const token = first![1]!;
  // Gradle watches once it has made its first swap, which changed nothing.
  if (android) await sleep(20000);

  edit(files.app, ["app one", "app two"]);
  await dev.printed(
    "a save swaps a view and keeps its state",
    swapWithin,
    swapped,
    new RegExp(`seen app two ${token}`),
  );

  edit(files.kit, android ? [' one"', ' two"'] : ["kit one", "kit two"]);
  await dev.printed(
    "a save in another module swaps too",
    swapWithin,
    swapped,
    new RegExp(`seen kit two kept ${token}`),
  );

  if (android) {
    edit(
      files.app,
      ['tell("app two")', "words()"],
      ["  Column {", "  fun words() = tell(added())\n  Column {"],
    );
    write(
      files.app,
      `${readFileSync(join(root, files.app), "utf8")}\nprivate fun added() = "app three"\n`,
    );
  } else
    edit(
      files.app,
      ['tell("app two")', "tell(added)"],
      ["  private func tell", '  private var added: String { "app three" }\n\n  private func tell'],
    );
  await dev.printed("a new function comes with the swap", swapWithin, swapped, /seen app three/);

  edit(files.app, ['"app three"', '"app three" + nothing']);
  await dev.printed(
    "a compile error is printed",
    swapWithin,
    /(ContentView\.swift|HelloScreen\.kt):\d+.*\n?.*nothing|nothing/,
  );
  edit(files.app, ['"app three" + nothing', '"app four"']);
  await dev.printed("its fix swaps into the app that's open", swapWithin, swapped, /seen app four/);

  if (android) {
    edit(files.app, ["  Column {", '  check(token == "") { "boom" }\n  Column {']);
    await dev.printed("what a swap throws is printed", swapWithin, /threw: .*boom/);
    edit(files.app, ['  check(token == "") { "boom" }\n', ""], ["app four", "app five"]);
    await dev.printed("the app goes on after it", swapWithin, swapped, /seen app five/);
    await run(adb(), "shell", "am", "force-stop", id);
    await run(adb(), "shell", "monkey", "-p", id, "-c", "android.intent.category.LAUNCHER", "1");
    await dev.printed(
      "an app opened again gets the last swap",
      swapWithin,
      /seen app five/,
      /seen kit two kept/,
    );
  } else {
    edit(files.app, ["ContentView().env", "ContentView().padding().env"]);
    await sleep(3000);
    dev.none(/./);
    console.log("ok: editing a preview does nothing to the app");
  }

  if (android) edit(files.kit, ["@Composable\nfun", "class Kit\n\n@Composable\nfun"]);
  else edit(files.kit, ["  let tell", "  let size = 1\n  let tell"]);
  await dev.printed(
    "what can't be swapped is built",
    buildWithin,
    /changed/,
    opened,
    /seen kit two kept/,
  );

  if (android) {
    edit(files.words, ['"kit"', '"java kit"']);
    await dev.printed(
      "a module whose functions can't be swapped is built",
      buildWithin,
      /Words\.java changed/,
      opened,
      /seen java kit two kept/,
    );
    await sleep(20000);
  }

  write(
    files.more,
    android
      ? 'package dev.tscore.hello\n\nfun more() = "app six"\n'
      : 'func more() -> String { "app six" }\n',
  );
  if (!android) await dev.printed("a new Swift file is built", buildWithin, opened);
  edit(files.app, [android ? '"app five"' : '"app four"', "more()"]);
  await dev.printed("a new file's function is used", swapWithin, swapped, /seen app six/);
}

await run("npx", "vp", "pack");
makeApp();
const dev = new Dev();
try {
  await check(dev);
} finally {
  dev.child.kill();
  if (android) await run(adb(), "uninstall", id).catch(() => {});
  else if (platform === "ios")
    await run("xcrun", "simctl", "uninstall", "booted", id).catch(() => {});
  else await runTool(["pkill", "-f", `${root}/.tscore/xcode/mac/Build/Products`]);
}
await sleep(3000);
const left = (await runTool(["pgrep", "-fl", "appname=gradlew"])).stdout;
if (android && left.includes(root)) throw new Error(`tscore dev left Gradle running: ${left}`);
