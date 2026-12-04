// The TypeScript 7 checker tscore reads cores with: scriptc's own, tsc-ts, in this process. Its program, the node
// tests TypeScript 5 had, and the docs, tags and positions the surface reads.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import * as ts from "tsc-ts/api";

import { ToolError } from "./errors.ts";

export { ts };

const kind =
  <T extends ts.Node>(of: ts.SyntaxKind) =>
  (node: ts.Node | undefined): node is T =>
    node?.kind === of;

export const isIdentifier = kind<ts.Identifier>(ts.SyntaxKind.Identifier);
export const isStringLiteral = kind<ts.StringLiteral>(ts.SyntaxKind.StringLiteral);
export const isNumericLiteral = kind<ts.NumericLiteral>(ts.SyntaxKind.NumericLiteral);
export const isNoSubstitutionTemplateLiteral = kind<ts.NoSubstitutionTemplateLiteral>(
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
);
export const isCallExpression = kind<ts.CallExpression>(ts.SyntaxKind.CallExpression);
export const isNewExpression = kind<ts.NewExpression>(ts.SyntaxKind.NewExpression);
export const isPropertyAccessExpression = kind<ts.PropertyAccessExpression>(
  ts.SyntaxKind.PropertyAccessExpression,
);
export const isQualifiedName = kind<ts.QualifiedName>(ts.SyntaxKind.QualifiedName);
export const isObjectLiteralExpression = kind<ts.ObjectLiteralExpression>(
  ts.SyntaxKind.ObjectLiteralExpression,
);
export const isArrayLiteralExpression = kind<ts.ArrayLiteralExpression>(
  ts.SyntaxKind.ArrayLiteralExpression,
);
export const isPropertyAssignment = kind<ts.PropertyAssignment>(ts.SyntaxKind.PropertyAssignment);
export const isShorthandPropertyAssignment = kind<ts.ShorthandPropertyAssignment>(
  ts.SyntaxKind.ShorthandPropertyAssignment,
);
export const isParenthesizedExpression = kind<ts.ParenthesizedExpression>(
  ts.SyntaxKind.ParenthesizedExpression,
);
export const isAsExpression = kind<ts.AsExpression>(ts.SyntaxKind.AsExpression);
export const isSatisfiesExpression = kind<ts.SatisfiesExpression>(
  ts.SyntaxKind.SatisfiesExpression,
);
export const isPrefixUnaryExpression = kind<ts.PrefixUnaryExpression>(
  ts.SyntaxKind.PrefixUnaryExpression,
);
export const isVariableDeclaration = kind<ts.VariableDeclaration>(
  ts.SyntaxKind.VariableDeclaration,
);
export const isParameter = kind<ts.ParameterDeclaration>(ts.SyntaxKind.Parameter);
export const isPropertyDeclaration = kind<ts.PropertyDeclaration>(
  ts.SyntaxKind.PropertyDeclaration,
);
export const isPropertySignature = kind<ts.PropertySignatureDeclaration>(
  ts.SyntaxKind.PropertySignature,
);
export const isMethodDeclaration = kind<ts.MethodDeclaration>(ts.SyntaxKind.MethodDeclaration);
export const isImportSpecifier = kind<ts.ImportSpecifier>(ts.SyntaxKind.ImportSpecifier);
export const isExportSpecifier = kind<ts.ExportSpecifier>(ts.SyntaxKind.ExportSpecifier);
export const isExportDeclaration = kind<ts.ExportDeclaration>(ts.SyntaxKind.ExportDeclaration);

/** Where a node starts, after its leading trivia, as a line and column from 1. */
export function position(node: ts.Node): { file: string; line: number; column: number } {
  const file = ts.getSourceFileOfNode(node);
  const { line, character } = ts.getLineAndCharacterOfPosition(file, ts.tokenStartOfNode(node));
  return { file: file.fileName, line: line + 1, column: character + 1 };
}

/** The JSDoc written above a declaration: a const's is on its statement. */
function jsDocOf(node: ts.Node): readonly ts.JSDoc[] {
  if (isVariableDeclaration(node) && node.parent?.parent) return ts.getJSDoc(node.parent.parent);
  return ts.getJSDoc(node);
}

const textOf = (comment: ts.NodeList<ts.JSDocComment> | undefined) =>
  (comment?.nodes ?? []).map((part) => part.text).join("");

/** A symbol's documentation, as TypeScript 5's getDocumentationComment read it: each declaration's text, without its tags. */
export function docsOf(symbol: ts.Symbol | undefined): string {
  if (!symbol) return "";
  return symbol.declarations
    .flatMap((declaration) => jsDocOf(declaration).map((doc) => textOf(doc.comment).trim()))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/** Whether one of a symbol's declarations has this JSDoc tag. */
export function hasTag(symbol: ts.Symbol, name: string): boolean {
  return symbol.declarations.some((declaration) =>
    jsDocOf(declaration).some((doc) => doc.tags?.nodes.some((tag) => tag.tagName.text === name)),
  );
}

/** The suffixes of tsc-ts's packages for each C library a system can have; other systems have one, without a suffix. */
const libcs: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: ["-gnu", "-musl"],
  win32: ["-msvc"],
};

/** TypeScript 7's lib files, which tsc-ts's package for this system carries. */
const libraryDirectory = (() => {
  const api = createRequire(createRequire(import.meta.url).resolve("tsc-ts/package.json"));
  for (const suffix of libcs[process.platform] ?? [""]) {
    try {
      const lib = join(
        dirname(api.resolve(`@tsc-ts/${process.platform}-${process.arch}${suffix}/package.json`)),
        "lib",
      );
      if (existsSync(lib)) return lib;
    } catch {}
  }
  throw new Error(
    `tsc-ts has no package for ${process.platform}-${process.arch}: install tscore again on this system`,
  );
})();

const host: ts.ProgramHost = {
  getCurrentDirectory: () => process.cwd(),
  useCaseSensitiveFileNames: () => process.platform === "linux",
  getDefaultLibraryDirectory: () => libraryDirectory,
};

/** The project's compiler options: its tsconfig's, or a core's defaults without one. */
export function optionsOf(config: string | undefined): ts.CompilerOptions {
  if (!config)
    return {
      strict: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    };
  const parsed = ts.parseConfigFile(config, host);
  const errors = parsed.diagnostics.filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0)
    throw new ToolError(
      errors
        .map((error) => `${config}: ${ts.flattenDiagnosticMessageText(error, "\n")}`)
        .join("\n"),
      "tsconfig",
    );
  return parsed.options;
}

export function createProgram(
  root: string,
  entry: string,
  options: ts.CompilerOptions,
): ts.Program {
  return ts.createProgram({
    rootNames: [entry],
    options,
    host: { ...host, getCurrentDirectory: () => root },
  });
}
