import type { Values } from "../args.ts";
import { loadProject } from "../build/project.ts";
import { fail } from "../errors.ts";
import { writeApis } from "./apis.ts";
import { checked } from "./checked.ts";

/** tscore generate: the APIs only, on any system. */
export function generate(values: Values, [entry]: string[]) {
  const project = loadProject(process.cwd(), entry);
  const surface = checked(project, true);
  if (!values.swift && !values.kotlin && !values.csharp && !values.rust)
    fail(
      "tscore generate needs --swift, --kotlin, --csharp or --rust: the folders to write the APIs into",
      "usage",
    );
  writeApis(project, surface, values, !values.release, (file) => console.log(file));
}
