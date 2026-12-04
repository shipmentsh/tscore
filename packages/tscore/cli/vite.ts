// tscore's Vite plugin for web apps. On a device the generated code keeps each `keep: true` state under its export's
// name; on a page the core is plain JavaScript that never learns those names, so the plugin adds them as it builds.
import type { Plugin } from "vite-plus";

type Node = { type: string; [key: string]: unknown };

export function tscore(): Plugin {
  return {
    name: "tscore",
    // After TypeScript is stripped, so the code parses as JavaScript.
    enforce: "post",
    transform(code, id) {
      if (id.includes("/node_modules/") || !/\bkeep\s*:\s*true\b/.test(code)) return null;
      const names = keptNames(this.parse(code) as unknown as Node);
      if (names.length === 0) return null;
      const calls = names.map((name) => `__tscoreKept(${JSON.stringify(name)}, ${name});`);
      return {
        code: `${code}\nimport { keptOnWeb as __tscoreKept } from "tscore";\n${calls.join("\n")}\n`,
        map: null,
      };
    },
  };
}

/** The exports made with tscore's state(..., { keep: true }). */
function keptNames(program: Node): string[] {
  const body = program["body"] as Node[];
  const states = new Set<string>();
  for (const node of body) {
    if (node.type !== "ImportDeclaration" || (node["source"] as Node)["value"] !== "tscore")
      continue;
    for (const specifier of node["specifiers"] as Node[]) {
      const imported = specifier["imported"] as Node | undefined;
      if (imported?.["name"] === "state")
        states.add((specifier["local"] as Node)["name"] as string);
    }
  }
  const names: string[] = [];
  for (const node of body) {
    const declaration = node["declaration"] as Node | null | undefined;
    if (node.type !== "ExportNamedDeclaration" || declaration?.type !== "VariableDeclaration")
      continue;
    for (const declarator of declaration["declarations"] as Node[]) {
      const init = declarator["init"] as Node | null;
      const id = declarator["id"] as Node;
      if (id.type === "Identifier" && init !== null && isKeptState(init, states))
        names.push(id["name"] as string);
    }
  }
  return names;
}

function isKeptState(init: Node, states: Set<string>): boolean {
  if (init.type !== "CallExpression") return false;
  const callee = init["callee"] as Node;
  if (callee.type !== "Identifier" || !states.has(callee["name"] as string)) return false;
  const options = (init["arguments"] as Node[])[1];
  if (options?.type !== "ObjectExpression") return false;
  return (options["properties"] as Node[]).some((property) => {
    const key = property["key"] as Node | undefined;
    const value = property["value"] as Node | undefined;
    return (
      property.type === "Property" &&
      (key?.["name"] === "keep" || key?.["value"] === "keep") &&
      value?.type === "Literal" &&
      value["value"] === true
    );
  });
}
