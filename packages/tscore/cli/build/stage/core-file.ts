import { dirname } from "node:path";

import { importPath } from "../../files.ts";
import { identifier } from "../../generate/language.ts";
import type { nativeCalls } from "../../surface/natives.ts";
import { ts } from "../../syntax.ts";
import { webNamesIn } from "./web-names.ts";

/**
 * A core file as scriptc compiles it: with an import of the web names it uses, and its native() calls swapped for
 * forwarders. Both keep its lines, so scriptc's errors point at the right ones, but a column after a swapped call on its
 * line moves. suffix is the imports added after its text, or nothing when the text itself was changed.
 */
export function stagedFile(
  file: ts.SourceFile,
  path: string,
  program: ts.Program,
  checker: ts.TypeChecker,
  natives: ReturnType<typeof nativeCalls>,
  tscore: string = "tscore",
): { text: string; suffix: string | undefined } {
  const used = webNamesIn(file, program, checker);
  let text = file.text;
  let suffix = used.length > 0 ? `\n;import { ${used.join(", ")} } from "${tscore}/web";\n` : "";
  const start = (node: ts.Node) => ts.tokenStartOfNode(node);
  const forwarded = natives
    .filter((call) => call.file === file.fileName)
    .sort((a, b) => start(b.node) - start(a.node));
  for (const call of forwarded) {
    const lines = text.slice(start(call.node), call.node.end).split("\n").length;
    text = `${text.slice(0, start(call.node))}native_${identifier(call.id)}${"\n".repeat(lines - 1)}${text.slice(call.node.end)}`;
  }
  if (forwarded.length === 0) return { text: text + suffix, suffix };
  const names = [...new Set(forwarded.map((call) => `native_${identifier(call.id)}`))];
  suffix += `\n;import { ${names.join(", ")} } from "${importPath(dirname(path), "natives.ts")}";\n`;
  return { text: text + suffix, suffix: undefined };
}
