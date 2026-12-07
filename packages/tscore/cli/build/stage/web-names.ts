import {
  isExportSpecifier,
  isIdentifier,
  isImportSpecifier,
  isMethodDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignature,
  isQualifiedName,
  ts,
} from "../../syntax.ts";

/** Names the web gives every script, which the core gets from tscore/web instead of from scriptc. */
export const webNames = new Set([
  "fetch",
  "Headers",
  "Request",
  "Response",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "WebSocket",
  "Event",
  "MessageEvent",
  "CloseEvent",
  "console",
  "crypto",
  "CryptoKey",
  "performance",
]);

/** The web names packages get from tscore/web. Their console stays scriptc's own, which takes calls of any shape. */
export const packageNames = new Set([...webNames].filter((name) => name !== "console"));

/** The web names a file uses that only the platform declares. */
export function webNamesIn(
  file: ts.SourceFile,
  program: ts.Program,
  checker: ts.TypeChecker,
): string[] {
  const used = new Set<string>();
  ts.walkPreorder(file, (node) => {
    if (!isIdentifier(node) || !webNames.has(node.text) || !isFreeReference(node)) return;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    if (
      declarations.length > 0 &&
      declarations.every((declaration) =>
        isLibraryFile(ts.getSourceFileOfNode(declaration), program),
      )
    )
      used.add(node.text);
  });
  return [...used].sort();
}

function isFreeReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    (isPropertyAccessExpression(parent) && parent.name === node) ||
    (isQualifiedName(parent) && parent.right === node)
  )
    return false;
  if (
    (isPropertyAssignment(parent) ||
      isPropertyDeclaration(parent) ||
      isMethodDeclaration(parent) ||
      isPropertySignature(parent)) &&
    parent.name === node
  )
    return false;
  return !isImportSpecifier(parent) && !isExportSpecifier(parent);
}

function isLibraryFile(file: ts.SourceFile, program: ts.Program): boolean {
  return (
    program.isSourceFileDefaultLibrary(file) ||
    (file.isDeclarationFile && /[\\/]node_modules[\\/]/.test(file.fileName))
  );
}
