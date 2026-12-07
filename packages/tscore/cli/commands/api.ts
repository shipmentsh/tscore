import type { Values } from "../args.ts";
import { apiText, isLanguage } from "../build/apis.ts";
import { loadProject } from "../build/project.ts";
import { fail } from "../errors.ts";
import { checked } from "./checked.ts";

/** tscore api: the core's API in one language, printed, on any system. */
export function api(values: Values, [language, entry]: string[]) {
  if (!isLanguage(language))
    fail("tscore api needs swift, kotlin, csharp or rust: the language to print", "usage");
  const project = loadProject(process.cwd(), entry);
  const surface = checked(project, true);
  const namespace = values.package ?? values.namespace ?? "app";
  process.stdout.write(apiText(project, surface, language, namespace));
}
