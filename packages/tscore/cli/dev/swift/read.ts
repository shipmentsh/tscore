// Reads a Swift file as tscore dev compares it: its imports, the functions and computed properties whose bodies can be
// swapped, and the rest.
import { run } from "../../tools.ts";
import { withoutComments } from "./comments.ts";
import { errorLines } from "./errors.ts";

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
export type Member = {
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

/** What reading a file gathers as it goes. */
type Reading = Omit<SwiftSource, "rest"> & { bytes: Buffer; cut: Range[] };

const at = "@".charCodeAt(0);
const types = new Set(["struct_decl", "class_decl", "enum_decl", "actor_decl", "extension_decl"]);
/** Declarations a dynamic replacement can't stand for. */
const fixed =
  /(\bsome\s+(Scene|Commands)$)|(^|\s)(override|@objc|@IBAction|@NSManaged|required|optional|lazy|@inlinable|@_transparent)\b/;

/** Reads a Swift file's parts, or gives the compiler's errors when it doesn't parse, or nothing when it can't be read. */
export async function readSwift(
  file: string,
  text: string,
  swiftc: string[],
): Promise<SwiftSource | { errors: string } | undefined> {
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
    return { errors: errorLines(output).join("\n") };
  const parsed = parse(stdout);
  if (!parsed) return;
  const reading: Reading = { bytes: Buffer.from(text), imports: [], members: new Map(), cut: [] };
  visit(reading, parsed.items ?? [], "");
  return { imports: reading.imports, members: reading.members, rest: restOf(reading) };
}

/** swiftc cuts its JSON short for some files. */
function parse(json: string): Node | undefined {
  try {
    return JSON.parse(json) as Node;
  } catch {}
}

/** A view's body, or a modifier's. */
export const isBody = (member: Member) =>
  member.name === "body" && /\bsome\s+View$/.test(member.head);

const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

const slice = ({ bytes }: Reading, start: number, end: number) =>
  bytes.toString("utf8", start, end);

function visit(reading: Reading, nodes: Node[], type: string) {
  let binding: Range | undefined;
  for (const node of nodes) {
    if (!node.range) continue;
    if (node._kind === "import_decl") reading.imports.push(lineAt(reading, node.range.start));
    if (types.has(node._kind)) nested(reading, node, type);
    // Xcode draws previews, not the app.
    if (node._kind === "macro_expansion_decl" && node.name?.base_name?.name === "Preview")
      reading.cut.push({ start: node.range.start, end: node.range.end + 1 });
    const body = bodyOf(node);
    // A property's own range is only its name; the binding before it starts at var.
    if (body) add(reading, node, type, startOf(reading, node, binding), body);
    binding = node._kind === "pattern_binding_decl" ? node.range : undefined;
  }
}

function nested(reading: Reading, node: Node, outer: string) {
  const own = node._kind === "extension_decl" ? node.extended_type : node.name?.base_name?.name;
  if (!own || (node._kind === "extension_decl" && node.where_requirements)) return;
  visit(reading, node.members ?? [], outer ? `${outer}.${own}` : own);
}

/** Where a declaration starts, with its attributes and modifiers. */
function startOf({ bytes }: Reading, node: Node, binding: Range | undefined): number {
  const attributes = (node.attrs ?? []).flatMap(({ range }) =>
    range ? [bytes[range.start - 1] === at ? range.start - 1 : range.start] : [],
  );
  return Math.min(node.range!.start, binding?.start ?? Infinity, ...attributes);
}

function add(reading: Reading, node: Node, type: string, start: number, body: Range) {
  const name = node.name?.base_name?.name;
  const head = withoutComments(slice(reading, start, body.start)).trim();
  if (!name || !/^\w+$/.test(name) || fixed.test(head) || conditional(reading, start)) return;
  const labels = (node.name!.args ?? []).map((label) => `${label || "_"}:`).join("");
  reading.members.set(`${type}|${squeeze(head)}`, {
    type,
    target: node._kind === "func_decl" ? `${name}(${labels})` : name,
    name,
    head,
    body: slice(reading, body.start, body.end + 1),
    line: slice(reading, 0, start).split("\n").length,
  });
  reading.cut.push({ start, end: body.end + 1 });
}

/** A function's body, or a computed property's that's only a getter. */
function bodyOf(node: Node): Range | undefined {
  if (node._kind === "func_decl") return node.body?.range;
  if (node._kind !== "var_decl" || node.accessors?.length !== 1) return undefined;
  const [accessor] = node.accessors;
  const body = accessor!.body?.range;
  return accessor!.get && body && accessor!.range!.start === body.start ? body : undefined;
}

/** Whether a declaration is inside #if, which may take it out of the app. */
function conditional(reading: Reading, start: number): boolean {
  let open = 0;
  for (const match of slice(reading, 0, start).matchAll(/^\s*#(if|endif)\b/gm))
    open += match[1] === "if" ? 1 : -1;
  return open > 0;
}

const lineAt = (reading: Reading, start: number) =>
  slice(reading, start, reading.bytes.indexOf("\n", start)).trim();

/** The file without what was cut from it, squeezed, so only a change that matters makes it differ. */
function restOf(reading: Reading): string {
  let rest = "";
  let last = 0;
  for (const { start, end } of reading.cut.sort((a, b) => a.start - b.start)) {
    rest += slice(reading, last, start);
    last = end;
  }
  rest += slice(reading, last, reading.bytes.length);
  return squeeze(withoutComments(rest));
}
