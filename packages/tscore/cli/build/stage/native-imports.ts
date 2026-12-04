import { relative } from "node:path";

import { BuildError } from "../../errors.ts";
import { importPath } from "../../files.ts";
import type { Surface, TypeRef } from "../../surface/types.ts";
import { ts } from "../../syntax.ts";
import type { Project } from "../project.ts";

const typeDeclarations = new Set([
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ClassDeclaration,
]);

/** The type imports natives.ts needs, by file: each interface and every named type its methods use, which must be exported. */
export function nativeImports(
  project: Project,
  surface: Surface,
  from = (file: string) => importPath(".", relative(project.root, file)),
): Map<string, string[]> {
  const imports = new Map<string, string[]>();
  for (const name of namesOf(surface)) {
    const file = surface.where[name];
    if (!file) continue;
    if (!isExported(project, file, name))
      throw new BuildError([
        {
          file,
          line: 1,
          column: 1,
          message: `export ${name}: the native interface's forwarders import it`,
          id: "native-export",
        },
      ]);
    const path = from(file);
    imports.set(path, [...(imports.get(path) ?? []), name]);
  }
  return imports;
}

/** Each native interface's name, and every named type its methods reach. */
function namesOf(surface: Surface): Set<string> {
  const names = new Set<string>();
  const visit = (type: TypeRef) => {
    if (type.kind === "named") {
      if (names.has(type.name)) return;
      names.add(type.name);
      const named = surface.types.find((candidate) => candidate.name === type.name);
      if (named?.kind === "struct") named.fields.forEach((field) => visit(field.type));
      if (named?.kind === "union")
        named.cases.forEach((c) => c.fields.forEach((field) => visit(field.type)));
    } else if (type.kind === "array" || type.kind === "map" || type.kind === "optional")
      visit(type.of);
  };
  for (const native of surface.natives) {
    names.add(native.interfaceName);
    for (const method of native.methods) {
      method.params.forEach((param) => visit(param.type));
      if (method.returns) visit(method.returns);
    }
  }
  return names;
}

function isExported(project: Project, file: string, name: string): boolean {
  const declaration = project.program.getSourceFile(file);
  return Boolean(
    declaration?.statements.nodes.some(
      (statement) =>
        typeDeclarations.has(statement.kind) &&
        (statement as { name?: ts.Identifier }).name?.text === name &&
        ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export,
    ),
  );
}
