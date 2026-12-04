import { isIdentifier, isStringLiteral, ts } from "../syntax.ts";
import type { Problem } from "../surface/problems.ts";
import type { Project } from "./project.ts";
import { scriptc } from "./scriptc.ts";

/** How scriptc blames a call site when the package behind it didn't compile. */
const blamesCaller =
  /^(?:method calls like '|the reference to '[^']+' \(a binding form with no lowering\)|calls of the generic method ')/;

/** Packages that don't compile, each with a build of the same code that does. */
const compiledTwins = new Map([["lodash", "lodash-es"]]);

/** What scriptc coverage writes about the packages it couldn't compile. */
type Coverage = {
  nodeIslands?: {
    islands?: {
      package: string;
      class: string;
      reason: string;
      diagnostic: string;
      at?: { file: string; line: number; column: number };
    }[];
  };
};

/**
 * The problems a failed build gets in place of scriptc's: a default import of a package whose types have no default
 * export gets the namespace import that compiles, a problem in a package with a compiled twin names the twin, and
 * when scriptc blames a call site for a package it couldn't compile, each such package's first reason comes too, from
 * scriptc coverage.
 */
export async function explain(
  project: Project,
  errors: Problem[],
  stageDir: string,
  atRoot: (text: string) => string,
  signal?: AbortSignal,
): Promise<Problem[]> {
  const explained = errors.map((problem) => {
    const twin = twinFix(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(problem.file)?.[1]);
    return namespaceImportFix(project, problem) ?? (twin ? { ...problem, fix: twin } : problem);
  });
  // A default import the namespace import fixes needs no package's reason.
  if (!explained.some((problem, i) => problem === errors[i] && isBlamed(problem)))
    return explained;
  const { stdout } = await scriptc(
    ["coverage", "entry.ts", "--coverage", "reached", "--print=diagnostics"],
    stageDir,
    undefined,
    signal,
  );
  let coverage: Coverage;
  try {
    coverage = JSON.parse(stdout) as Coverage;
  } catch {
    return explained;
  }
  const causes = (coverage.nodeIslands?.islands ?? [])
    .filter((island) => island.class === "gap" && island.at !== undefined)
    .map(
      (island): Problem => ({
        file: atRoot(island.at!.file),
        line: island.at!.line,
        column: island.at!.column,
        id: island.diagnostic,
        message: `${island.package} doesn't compile: ${atRoot(island.reason.replace(/^SC\d+: /, ""))}`,
        fix:
          twinFix(island.package) ??
          `use another package, or vendor the parts of ${island.package} the core uses as its own code and change this`,
      }),
    );
  return [...explained, ...causes];
}

/** The fix that names a package's compiled twin, if it has one. */
function twinFix(name: string | undefined): string | undefined {
  const twin = name === undefined ? undefined : compiledTwins.get(name);
  return twin && `import from "${twin}", the same functions as ES modules, which compile`;
}

function isBlamed(problem: Problem): boolean {
  return problem.id === "SC1090" && blamesCaller.test(problem.message);
}

/** `import yaml from "js-yaml"` where js-yaml's types have no default export: scriptc compiles `import * as yaml`. */
function namespaceImportFix(project: Project, problem: Problem): Problem | undefined {
  const name = /^the reference to '([^']+)' \(a binding form with no lowering\)/.exec(
    problem.message,
  )?.[1];
  const file = name && project.program.getSourceFile(problem.file);
  if (!name || !file) return undefined;
  for (const statement of file.statements.nodes) {
    if (statement.kind !== ts.SyntaxKind.ImportDeclaration) continue;
    const declaration = statement as ts.ImportDeclaration;
    const clause = declaration.importClause;
    if (
      !clause?.name ||
      !isIdentifier(clause.name) ||
      clause.name.text !== name ||
      clause.isTypeOnly ||
      !isStringLiteral(declaration.moduleSpecifier) ||
      declaration.moduleSpecifier.text.startsWith(".")
    )
      continue;
    const module = project.program
      .getTypeChecker()
      .getSymbolAtLocation(declaration.moduleSpecifier);
    const exports = module?.getExports();
    if (!exports || exports.has("default" as ts.__String) || exports.has("export=" as ts.__String))
      return undefined;
    const specifier = declaration.moduleSpecifier.text;
    return {
      ...problem,
      fix: `import * as ${name} from "${specifier}": ${specifier}'s types have no default export, and scriptc compiles its exports through a namespace import`,
    };
  }
  return undefined;
}
