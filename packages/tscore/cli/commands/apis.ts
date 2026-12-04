import type { Values } from "../args.ts";
import { writeApi } from "../build/apis.ts";
import type { Project } from "../build/project.ts";
import { fail } from "../errors.ts";
import type { Surface } from "../surface/types.ts";

/** Refuses API flags that miss what they need, before any work. */
export function checkApiFlags(values: Values) {
  if ((values.kotlin || values.jni) && !values.package)
    fail(
      `--${values.kotlin ? "kotlin" : "jni"} needs --package, the Kotlin package for the API`,
      "usage",
    );
  if (values.csharp && !values.namespace)
    fail("--csharp needs --namespace, the C# namespace for the API", "usage");
}

/** Writes the APIs the flags ask for, and tells wrote of each file as it's written. */
export function writeApis(
  project: Project,
  surface: Surface,
  values: Values,
  dev: boolean,
  wrote: (file: string) => void = () => {},
) {
  if (values.swift) wrote(writeApi(project, surface, "swift", values.swift, dev));
  if (values.kotlin)
    wrote(writeApi(project, surface, "kotlin", values.kotlin, dev, values.package!));
  if (values.csharp)
    wrote(writeApi(project, surface, "csharp", values.csharp, dev, values.namespace!));
  if (values.rust) wrote(writeApi(project, surface, "rust", values.rust, dev));
}
