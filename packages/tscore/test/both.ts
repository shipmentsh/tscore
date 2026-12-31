// tscore dev --both: the iPhone and Android apps share one core and follow each other's screens. node test/both.ts
// The app is the starter with a list and a note screen. Its views say what they show through the core, whose log tscore
// dev prints. The iPhone app opens a note when the core asks it to; the Android app gets there only by following.
import { spawn, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { adb } from "../cli/android/adb.ts";
import { run as runTool } from "../cli/tools.ts";

const tscore = join(import.meta.dirname, "..");
const root = join(import.meta.dirname, "build", "both");
/** Both apps build at once on a fresh machine, which takes minutes. */
const openWithin = 900000;
const within = 60000;

const core = `import { derived, state } from "tscore";

export type Note = { id: string; title: string };
export const notes = state<Note[]>([]);
/** A note the iPhone app is to open, as a person tapping it would. */
export const requested = state("");

export async function addNote(title: string) {
  notes.set([...notes.get(), { id: String(notes.get().length + 1), title }]);
}

export async function request(id: string) {
  requested.set(id);
}

export async function seen(text: string) {
  console.log(\`seen \${text}\`);
}

export function noteScreen(id: string) {
  return { title: derived(() => notes.get().find((note) => note.id === id)?.title ?? "") };
}
`;

const swiftApp = `import SwiftUI

struct ContentView: View {
  @Environment(HelloCore.self) private var core
  @State private var path: [String] = []

  var body: some View {
    NavigationStack(path: $path) {
      List(core.notes) { note in
        NavigationLink(note.title, value: note.id)
      }
      .navigationDestination(for: String.self) { id in
        NoteView(screen: core.noteScreen(id: id))
      }
    }
    .task(id: core.notes.count) { try? await core.seen(text: "ios list \\(core.notes.count)") }
    .onChange(of: core.requested) { _, id in if !id.isEmpty { path.append(id) } }
    .onAppear {
      core.followScreens { screen in
        guard screen.name == "noteScreen", let id = screen.argument(0, as: String.self) else { return }
        if screen.opened { path.append(id) } else { path.removeAll { $0 == id } }
      }
    }
  }
}

struct NoteView: View {
  @Environment(HelloCore.self) private var core
  @State var screen: NoteScreenModel

  var body: some View {
    Text(screen.title)
      .task(id: screen.title) { if !screen.title.isEmpty { try? await core.seen(text: "ios note \\(screen.title)") } }
      .onDisappear { Task { try? await core.seen(text: "ios note closed") } }
  }
}
`;

const kotlinApp = `package dev.tscore.hello

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.builtins.serializer

@Composable
fun HelloScreen(core: HelloCore) {
  val notes by core.notes.collectAsStateWithLifecycle()
  var open by remember { mutableStateOf<String?>(null) }
  DisposableEffect(core) {
    core.followScreens { screen ->
      if (screen.name != "noteScreen") return@followScreens
      val id = screen.argument(0, String.serializer())
      open = if (screen.opened) id else if (open == id) null else open
    }
    onDispose {}
  }
  LaunchedEffect(notes.size) { core.seen("android list \${notes.size}") }
  val id = open
  if (id == null) {
    LazyColumn {
      items(notes, key = { it.id }) { note ->
        ListItem(headlineContent = { Text(note.title) }, modifier = Modifier.clickable { open = note.id })
      }
    }
  } else {
    BackHandler { open = null }
    NoteScreen(core, id)
  }
}

@Composable
fun NoteScreen(core: HelloCore, id: String) {
  val screen = remember(id) { core.noteScreen(id) }
  DisposableEffect(screen) { onDispose { screen.close() } }
  val title by screen.title.collectAsStateWithLifecycle()
  Text(title)
  LaunchedEffect(title) { if (title.isNotEmpty()) core.seen("android note $title") }
}
`;

const files = {
  swift: "apple/Hello/ContentView.swift",
  kotlin: "android/app/src/main/kotlin/dev/tscore/hello/HelloScreen.kt",
};

function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function makeApp() {
  const starter = join(tscore, "../../starters/basic");
  const skipped =
    /^(node_modules|windows|linux|web|\.tscore|core)$|(^|\/)(build|\.gradle|Generated|xcuserdata)$/;
  rmSync(root, { recursive: true, force: true });
  cpSync(starter, root, {
    recursive: true,
    filter: (path) => !skipped.test(relative(starter, path)),
  });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(tscore, join(root, "node_modules", "tscore"));
  write("core/index.ts", core);
  write(files.swift, swiftApp);
  write(files.kotlin, kotlinApp);
}

/** tscore dev, and what it has printed that no check has taken yet. */
class Dev {
  private output = "";
  private checked = "";
  readonly child: ChildProcess;

  constructor() {
    this.child = spawn(process.execPath, [join(tscore, "cli", "index.ts"), "dev", "--both"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [this.child.stdout!, this.child.stderr!])
      stream.setEncoding("utf8").on("data", (text: string) => {
        this.output += text;
        appendFileSync(join(root, "dev.log"), text);
      });
  }

  /** Waits for each of these in what's printed from here on, in any order. */
  async printed(what: string, wait: number, ...patterns: RegExp[]) {
    for (const until = Date.now() + wait; Date.now() < until; await sleep(50)) {
      if (!patterns.every((pattern) => pattern.test(this.output))) continue;
      this.checked += this.output;
      this.output = "";
      console.log(`ok: ${what}`);
      return;
    }
    throw new Error(
      `${what}: waited for ${patterns.join(" and ")} in\n${this.checked}-----\n${this.output}`,
    );
  }
}

async function call(fn: string, args: unknown[], android = false) {
  const command = [
    process.execPath,
    join(tscore, "cli", "index.ts"),
    "call",
    fn,
    JSON.stringify(args),
  ];
  const { code, output } = await runTool(android ? [...command, "--android"] : command, {
    cwd: root,
  });
  if (code !== 0) throw new Error(`tscore call ${fn} failed:\n${output}`);
  return output;
}

async function main() {
  makeApp();
  const dev = new Dev();
  try {
    await dev.printed(
      "both apps open on one core",
      openWithin,
      /Opened on the iPhone simulator/,
      /Opened on Android/,
      /shares the core of/,
      /seen ios list 0/,
      /seen android list 0/,
    );

    await call("addNote", ["Milk"]);
    await dev.printed(
      "a change shows in both apps",
      within,
      /seen ios list 1/,
      /seen android list 1/,
    );

    await call("addNote", ["Eggs"], true);
    await dev.printed(
      "a change from the Android side shows in both too",
      within,
      /seen ios list 2/,
      /seen android list 2/,
    );

    await call("request", ["1"]);
    await dev.printed(
      "the Android app follows the screen the iPhone app opens",
      within,
      /seen ios note Milk/,
      /seen android note Milk/,
    );

    await runTool([adb(), "shell", "input", "keyevent", "KEYCODE_BACK"]);
    await dev.printed(
      "the iPhone app follows the Android app back",
      within,
      /seen ios note closed/,
    );

    const corePath = join(root, "core", "index.ts");
    writeFileSync(
      corePath,
      readFileSync(corePath, "utf8").replace("seen ${text}", "seen: ${text}"),
    );
    await dev.printed("a save reloads one core for both", within, /Reloaded [\s\S]*Reloaded /);
    const state = [
      process.execPath,
      join(tscore, "cli", "index.ts"),
      "state",
      "notes",
      "--android",
    ];
    const { output: notes } = await runTool(state, { cwd: root });
    if (!notes.includes("Eggs"))
      throw new Error(`after the reload, the Android app's core holds ${notes}`);
    console.log("ok: after a reload, both apps still share the core and its values");
  } finally {
    dev.child.kill();
  }
}

await main();
