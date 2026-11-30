import type { Values } from "../args.ts";
import { writeCSharp, writeKotlin, writeRust, writeSwift } from "../build/apis.ts";
import type { Project } from "../build/project.ts";
import { fail } from "../errors.ts";
import type { Surface } from "../surface/types.ts";

/** Writes the APIs the flags ask for, and tells wrote of each file as it's written. */
export function writeApis(
  project: Project,
  surface: Surface,
  values: Values,
  dev: boolean,
  wrote: (file: string) => void = () => {},
) {
  if (values.swift) wrote(writeSwift(project, surface, values.swift, dev));
  if (values.kotlin) {
    const kotlinPackage =
      values.package ?? fail("--kotlin needs --package, the Kotlin package for the API", "usage");
    wrote(writeKotlin(project, surface, values.kotlin, kotlinPackage, dev));
  }
  if (values.csharp) {
    const namespace =
      values.namespace ?? fail("--csharp needs --namespace, the C# namespace for the API", "usage");
    wrote(writeCSharp(project, surface, values.csharp, namespace, dev));
  }
  if (values.rust) wrote(writeRust(project, surface, values.rust, dev));
}
