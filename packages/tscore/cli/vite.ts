// tscore's Vite plugin for web apps. On a device the generated code keeps each `keep: true` state under its export's
// name; on a page the core is plain JavaScript that never learns those names, so the plugin adds them as it builds.
type Node = { type: string; [key: string]: unknown };

type TransformContext = {
  parse(code: string): unknown;
};

export interface TScoreVitePlugin {
  name: string;
  enforce: "post";
  transform(this: TransformContext, code: string, id: string): { code: string; map: null } | null;
}

const packageNames = new Set(["tscore", "@shipmentsh/tscore"]);

export function tscore(): TScoreVitePlugin {
  return {
    name: "tscore",
    // After TypeScript is stripped, so the code parses as JavaScript.
    enforce: "post",
    transform(code, id) {
      if (/[\\/]node_modules[\\/]/.test(id) || !/\bkeep\s*:\s*true\b/.test(code)) return null;
      const found = keptNames(this.parse(code) as unknown as Node);
      if (found === null || found.names.length === 0) return null;
      const calls = found.names.map((name) => `__tscoreKept(${JSON.stringify(name)}, ${name});`);
      return {
        code: `${code}\nimport { keptOnWeb as __tscoreKept } from ${JSON.stringify(found.source)};\n${calls.join("\n")}\n`,
        map: null,
      };
    },
  };
}

/** The exports made with tscore's state(..., { keep: true }), and the name the file imported tscore by. */
function keptNames(program: Node): { source: string; names: string[] } | null {
  const body = program["body"] as Node[];
  const states = new Set<string>();
  let source: string | null = null;
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const from = (node["source"] as Node)["value"];
    if (typeof from !== "string" || !packageNames.has(from)) continue;
    for (const specifier of node["specifiers"] as Node[]) {
      const imported = specifier["imported"] as Node | undefined;
      if (imported?.["name"] === "state") {
        states.add((specifier["local"] as Node)["name"] as string);
        source = from;
      }
    }
  }
  if (source === null) return null;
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
  return { source, names };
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
