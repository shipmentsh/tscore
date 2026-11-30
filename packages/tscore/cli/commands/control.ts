// tscore state and tscore call: one call to the running debug app's core, its JSON reply indented.
import type { Values } from "../args.ts";
import { loadProject } from "../build/project.ts";
import { callApp } from "../control/call.ts";
import { fail } from "../errors.ts";

export async function state(values: Values, [name]: string[]) {
  const project = loadProject(process.cwd());
  const args = JSON.stringify(name ? [name] : []);
  console.log(indent(await callApp(project, "tscore.state", args, 0, Boolean(values.android))));
}

export async function call(values: Values, [name, args = "[]"]: string[]) {
  const project = loadProject(process.cwd());
  const fn =
    name ??
    fail("tscore call needs a function's name, like tscore call greet '[\"Ada\"]'", "usage");
  if (!isJsonArray(args))
    fail(`tscore call takes its args as a JSON array, like '["Ada", 2]', not ${args}`, "usage");
  const model = Number(values.model ?? 0);
  if (!Number.isInteger(model) || model < 0)
    fail(`--model is a screen model's id, a whole number, not ${values.model}`, "usage");
  console.log(indent(await callApp(project, fn, args, model, Boolean(values.android))));
}

function isJsonArray(text: string): boolean {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

const indent = (reply: string) => JSON.stringify(JSON.parse(reply), null, 2);
