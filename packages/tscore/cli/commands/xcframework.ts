import type { Values } from "../args.ts";
import { writeSwift } from "../build/apis.ts";
import { loadProject } from "../build/project.ts";
import { packXCFramework } from "../build/xcframework.ts";
import { checked } from "./checked.ts";

/** tscore xcframework: every Apple slice in one XCFramework, to ship the core to apps that don't run tscore. */
export async function xcframework(values: Values, [entry]: string[]) {
  const dev = !values.release;
  const project = loadProject(process.cwd(), entry);
  const surface = checked(project);
  const framework = await packXCFramework(project, surface, values.out ?? ".", dev);
  if (values.swift) writeSwift(project, surface, values.swift, dev);
  console.log(framework);
}
