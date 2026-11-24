// Swapping SwiftUI views while the app runs: reads what a saved Swift file changed, and when that's only what functions
// and computed properties do, writes them as dynamic replacements of the app's own and compiles those into a library.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { run } from "./build.ts";

type Range = { start: number; end: number };
type Node = {
  _kind: string;
  range?: Range;
  name?: { base_name?: { name?: string }; args?: string[] };
  extended_type?: string;
  where_requirements?: unknown[];
  members?: Node[];
  items?: Node[];
  attrs?: { range?: Range }[];
  accessors?: Node[];
  get?: boolean;
  body?: Node;
};

/** A function or computed property whose body can be swapped. */
type Member = {
  /** The type it's in, or nothing at the top of the file. */
  type: string;
  /** What @_dynamicReplacement names. */
  target: string;
  name: string;
  /** Its attributes, modifiers and signature, then its body. */
  head: string;
  body: string;
  line: number;
};

/** A Swift file as tscore dev compares it: what it's made of, with the parts that can be swapped taken out. */
export type SwiftSource = { imports: string[]; members: Map<string, Member>; rest: string };

const at = "@".charCodeAt(0);
const types = new Set(["struct_decl", "class_decl", "enum_decl", "actor_decl", "extension_decl"]);
/** Declarations a dynamic replacement can't stand for. */
const fixed =
  /(\bsome\s+(Scene|Commands)$)|(^|\s)(override|@objc|@IBAction|@NSManaged|required|optional|lazy|@inlinable|@_transparent)\b/;

/** Reads a Swift file's parts, or gives nothing when it doesn't parse, with the compiler's errors. */
export async function readSwift(
  file: string,
  text: string,
  swiftc: string[],
): Promise<SwiftSource | { errors: string }> {
  const { stdout, output } = await run([
    "xcrun",
    "swiftc",
    "-frontend",
    "-parse-as-library",
    ...swiftc.filter((word) => /^-D./.test(word)),
    "-dump-parse",
    "-dump-ast-format",
    "json",
    file,
  ]);
  if (/\berror: /.test(output) || !stdout.startsWith("{"))
    return {
      errors: errorLines(output).join("\n"),
    };
  return partsOf(JSON.parse(stdout) as Node, Buffer.from(text));
}

function partsOf(root: Node, bytes: Buffer): SwiftSource {
  const imports: string[] = [];
  const members = new Map<string, Member>();
  const cut: Range[] = [];
  const text = (start: number, end: number) => bytes.toString("utf8", start, end);

  function visit(nodes: Node[], type: string) {
    let binding: Range | undefined;
    for (const node of nodes) {
      if (!node.range) continue;
      if (node._kind === "import_decl") imports.push(lineAt(node.range.start));
      if (types.has(node._kind)) nested(node, type);
      // Xcode draws previews, not the app.
      if (node._kind === "macro_expansion_decl" && node.name?.base_name?.name === "Preview")
        cut.push({ start: node.range.start, end: node.range.end + 1 });
      const body = bodyOf(node);
      // A property's own range is only its name; the binding before it starts at var.
      if (body) add(node, type, startOf(node, binding), body);
      binding = node._kind === "pattern_binding_decl" ? node.range : undefined;
    }
  }

  /** Where a declaration starts, with its attributes and modifiers. */
  function startOf(node: Node, binding: Range | undefined): number {
    const attributes = (node.attrs ?? []).flatMap(({ range }) =>
      range ? [bytes[range.start - 1] === at ? range.start - 1 : range.start] : [],
    );
    return Math.min(node.range!.start, binding?.start ?? Infinity, ...attributes);
  }

  function nested(node: Node, outer: string) {
    const own = node._kind === "extension_decl" ? node.extended_type : node.name?.base_name?.name;
    if (!own || (node._kind === "extension_decl" && node.where_requirements)) return;
    visit(node.members ?? [], outer ? `${outer}.${own}` : own);
  }

  function add(node: Node, type: string, start: number, body: Range) {
    const name = node.name?.base_name?.name;
    const head = withoutComments(text(start, body.start)).trim();
    if (!name || !/^\w+$/.test(name) || fixed.test(head) || conditional(start)) return;
    const labels = (node.name!.args ?? []).map((label) => `${label || "_"}:`).join("");
    members.set(`${type}|${squeeze(head)}`, {
      type,
      target: node._kind === "func_decl" ? `${name}(${labels})` : name,
      name,
      head,
      body: text(body.start, body.end + 1),
      line: text(0, start).split("\n").length,
    });
    cut.push({ start, end: body.end + 1 });
  }

  /** Whether a declaration is inside #if, which may take it out of the app. */
  const conditional = (start: number) => {
    let open = 0;
    for (const match of text(0, start).matchAll(/^\s*#(if|endif)\b/gm))
      open += match[1] === "if" ? 1 : -1;
    return open > 0;
  };
  const lineAt = (start: number) => text(start, bytes.indexOf("\n", start)).trim();
  visit(root.items ?? [], "");
  let rest = "";
  let last = 0;
  for (const { start, end } of cut.sort((a, b) => a.start - b.start)) {
    rest += text(last, start);
    last = end;
  }
  rest += text(last, bytes.length);
  return { imports, members, rest: squeeze(withoutComments(rest)) };
}

/** A function's body, or a computed property's that's only a getter. */
function bodyOf(node: Node): Range | undefined {
  if (node._kind === "func_decl") return node.body?.range;
  if (node._kind !== "var_decl" || node.accessors?.length !== 1) return undefined;
  const [accessor] = node.accessors;
  const body = accessor!.body?.range;
  return accessor!.get && body && accessor!.range!.start === body.start ? body : undefined;
}

/** The compiler's errors, without the source it draws under each. */
export function errorLines(output: string): string[] {
  const lines = output.split("\n").filter((line) => /^([^\s|].*:\d+: )?error: /.test(line));
  return [...new Set(lines)];
}

const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

/** Swift with its comments taken out, and its strings left alone. */
export function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const string = /^(#*)("""|")/.exec(text.slice(i, i + 16));
    if (string) {
      const close = string[2]! + string[1]!;
      let end = i + string[0].length;
      while (end < text.length && !text.startsWith(close, end))
        end += text[end] === "\\" && string[1] === "" ? 2 : 1;
      out += text.slice(i, end + close.length);
      i = end + close.length;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", i)) {
      let depth = 0;
      do {
        const mark = text.slice(i, i + 2);
        if (mark === "/*") depth += 1;
        if (mark === "*/") depth -= 1;
        i += mark === "/*" || mark === "*/" ? 2 : 1;
      } while (depth > 0 && i < text.length);
    } else out += text[i++];
  }
  return out;
}

/** A file an app was built with, what it is now, and the members its patches replaced. */
export type SwiftFile = {
  file: string;
  /** Its module's swiftc command. */
  swiftc: string[];
  built: SwiftSource;
  now: SwiftSource;
  replaced: Set<string>;
};

/** What a file's saves since its build come to, or why a patch can't hold them. */
export function changesIn({ built, now, replaced }: SwiftFile): string | undefined {
  if (built.rest !== now.rest) return "more than what functions do changed";
  for (const [key, member] of built.members) {
    const current = now.members.get(key);
    if (!current) return `${member.name} changed more than its body, or went`;
    if (current.body !== member.body) replaced.add(key);
  }
}

/** Has every view in these files follow saves from the start: its patch replaces each body with the same one. */
export function followBodies({ built, replaced }: SwiftFile) {
  for (const [key, member] of built.members) if (isBody(member)) replaced.add(key);
}

/** Compiles the replaced and added members of one module's files into a library, or gives the compiler's errors. */
export async function patch(
  files: SwiftFile[],
  folder: string,
  number: number,
): Promise<{ library: string } | { errors: string; files: string[] }> {
  const { swiftc } = files[0]!;
  const module = flagAfter(swiftc, "-module-name");
  const name = `${module}Patch${number}`;
  const sources = join(folder, name);
  mkdirSync(sources, { recursive: true });
  const written = files.map((file) => {
    const path = join(sources, basename(file.file));
    writeFileSync(path, patchSource(module, file));
    return path;
  });
  const library = join(folder, `${number}-${module}.dylib`);
  const { code, output } = await run([
    "xcrun",
    "swiftc",
    ...kept(swiftc),
    "-Onone",
    "-parse-as-library",
    "-module-name",
    name,
    "-emit-library",
    "-module-cache-path",
    join(folder, "..", "PatchModules"),
    "-Xfrontend",
    "-disable-access-control",
    "-Xlinker",
    "-undefined",
    "-Xlinker",
    "dynamic_lookup",
    ...written,
    "-o",
    library,
  ]);
  if (code === 0) return { library };
  const errors = errorLines(output);
  return {
    errors: errors.join("\n") || output,
    files: files
      .map(({ file }) => file)
      .filter((file) => errors.some((line) => line.includes(`/${basename(file)}:`))),
  };
}

/** A view's body, or a modifier's. */
const isBody = (member: Member) => member.name === "body" && /\bsome\s+View$/.test(member.head);

function patchSource(module: string, { file, built, now, replaced }: SwiftFile): string {
  const write = ([key, member]: [string, Member]) => {
    const replacing = replaced.has(key) && built.members.has(key);
    if (!replacing && built.members.has(key)) return [];
    const located = `#sourceLocation(file: ${JSON.stringify(file)}, line: ${member.line})`;
    const head = replacing
      ? `@_dynamicReplacement(for: ${member.target}) ${member.head.replace(
          new RegExp(`\\b(var|func)(\\s+)(\`?)${member.name}\\3`),
          `$1$2__tscore_${member.name}`,
        )}`
      : member.head;
    const body = isBody(member)
      ? `{ let _ = TSCore.Swap.follow();${member.body.slice(1)}`
      : member.body;
    const code = `${located}\n${head} ${body}\n#sourceLocation()`;
    return [member.type ? `extension ${member.type} {\n${code}\n}` : code];
  };
  return [
    "// Generated by tscore dev. Do not edit.",
    ...new Set([...now.imports, "import TSCore"]),
    `@_private(sourceFile: ${JSON.stringify(basename(file))}) import ${module}`,
    "",
    ...[...now.members].flatMap(write),
    "",
  ].join("\n");
}

function flagAfter(words: string[], flag: string): string {
  return words[words.indexOf(flag) + 1]!;
}

/** Flags of the app's own command a patch needs, the first with a word after them. */
const withValue = new Set([
  "-sdk",
  "-target",
  "-I",
  "-F",
  "-Isystem",
  "-Fsystem",
  "-swift-version",
  "-Xcc",
  "-plugin-path",
  "-external-plugin-path",
  "-load-plugin-executable",
  "-enable-upcoming-feature",
  "-enable-experimental-feature",
  "-default-isolation",
  "-package-name",
  "-import-objc-header",
]);

function kept(swiftc: string[]): string[] {
  const words: string[] = [];
  for (let i = 1; i < swiftc.length; i++) {
    const word = swiftc[i]!;
    if (withValue.has(word)) words.push(word, swiftc[++i]!);
    else if (/^-(D|I|F|swift-version=|enable-bare-slash-regex|strict-concurrency=)/.test(word))
      words.push(word);
  }
  return words;
}
