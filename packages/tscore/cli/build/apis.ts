// Writes the core's API for each platform, and its surface as JSON.
import { join, relative } from "node:path";

import { reloadFolder } from "../dev/reach.ts";
import { posix, write } from "../files.ts";
import { csharpFile } from "../generate/csharp/index.ts";
import { kotlinFile } from "../generate/kotlin/index.ts";
import type { ApiOptions } from "../generate/language.ts";
import { rustFile } from "../generate/rust/index.ts";
import { swiftFile } from "../generate/swift/index.ts";
import type { Surface } from "../surface/types.ts";
import { apiOf, apiParts } from "./api-digest.ts";
import { writeHeader } from "./header.ts";
import type { Project } from "./project.ts";

export type Language = "swift" | "kotlin" | "csharp" | "rust";

export const isLanguage = (text: string | undefined): text is Language =>
  text === "swift" || text === "kotlin" || text === "csharp" || text === "rust";

/** Each language's file in dir, and its text. */
const languages: Record<
  Language,
  (project: Project, surface: Surface, dir: string, options: ApiOptions, namespace: string) => [string, string]
> = {
  swift: (project, surface, dir, options) => [
    join(dir, `${project.className}.swift`),
    swiftFile(surface, { ...options, module: project.module }),
  ],
  kotlin: (project, surface, dir, options, namespace) => [
    join(dir, ...namespace.split("."), `${project.className}.kt`),
    kotlinFile(surface, { ...options, namespace }),
  ],
  csharp: (project, surface, dir, options, namespace) => [
    join(dir, `${project.className}.cs`),
    csharpFile(surface, { ...options, namespace }),
  ],
  rust: (project, surface, dir, options) => [
    join(dir, `${project.name}_core.rs`),
    rustFile(surface, options),
  ],
};

/** Writes the core's API in the language into dir: Swift with its C header, Kotlin into its package's folder, Rust for
 * the app to include!. namespace is Kotlin's package or C#'s namespace. Returns the file's path. */
export function writeApi(
  project: Project,
  surface: Surface,
  language: Language,
  dir: string,
  dev: boolean,
  namespace = "",
): string {
  if (language === "swift") writeHeader(project);
  const [file, text] = apiFile(project, surface, language, dir, dev, namespace);
  write(file, text);
  return file;
}

/** The core's API in the language, as a release build writes it, for reading. */
export const apiText = (project: Project, surface: Surface, language: Language, namespace: string) =>
  apiFile(project, surface, language, "", false, namespace)[1];

function apiFile(
  project: Project,
  surface: Surface,
  language: Language,
  dir: string,
  dev: boolean,
  namespace: string,
): [string, string] {
  const options: ApiOptions = {
    name: project.name,
    className: project.className,
    grants: surface.grants.filter((grant) => dev || !grant.development).map((grant) => grant.text),
    source: posix(relative(project.root, project.entry)),
    ...(dev
      ? { dev: { folder: reloadFolder(project), api: apiOf(surface), parts: apiParts(surface) } }
      : {}),
  };
  return languages[language](project, surface, dir, options, namespace);
}

/** The surface as one JSON manifest, so a diff shows what changed for native code. Returns its path. */
export function writeSurface(project: Project, surface: Surface): string {
  const file = join(project.root, ".tscore", "core.surface.json");
  const where = Object.fromEntries(
    Object.entries(surface.where).map(([name, path]) => [
      name,
      posix(relative(project.root, path)),
    ]),
  );
  write(file, `${JSON.stringify({ ...surface, where }, null, 2)}\n`);
  return file;
}
