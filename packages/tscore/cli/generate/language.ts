// What the generators share: names, docs, and the parts of the surface each language writes.
import type { Fn, Stream, Surface, TypeRef, Value } from "../surface/types.ts";

export { identifier, pascal, upper } from "../surface/names.ts";

/** What every language's API is written from. dev is a debug build's: where it reloads from, and the API it was built
 * against, whole and by export. */
export type ApiOptions = {
  name: string;
  className: string;
  grants: string[];
  source: string;
  dev?: { folder: string; api: string; parts: Record<string, string> };
};

/** What the core's class and each screen model's have. */
export type Holder = { values: Value[]; events: Stream[]; functions: Fn[] };

export const coreHolder = (surface: Surface): Holder => ({
  values: surface.states,
  events: surface.events,
  functions: surface.functions,
});

/** Docs as /// lines, as Swift and Rust write them. */
export function lineComment(text: string, indent: string): string {
  return text
    ? text
        .split("\n")
        .map((line) => `${indent}/// ${line}\n`)
        .join("")
    : "";
}

/** A value's type: a named type has no empty value, so it's optional until the core sends its first. */
export const valueType = (type: TypeRef): TypeRef =>
  type.kind === "named" ? { kind: "optional", of: type } : type;

/** The budgets the core declared, as [function, ms]. */
export const budgetsOf = (surface: Surface) =>
  surface.functions.flatMap((fn) => (fn.budget === null ? [] : [[fn.name, fn.budget] as const]));

export const keptOf = (surface: Surface) => surface.states.filter((value) => value.keep);

/** What an empty value of each type is as JSON, which the app's own values start at anyway. */
const emptyJson: Partial<Record<TypeRef["kind"], string>> = {
  string: '""',
  number: "0",
  int: "0",
  boolean: "false",
  array: "[]",
  map: "{}",
  optional: "null",
};

/** The core's states made with a literal other than their type's empty value, as [state, JSON]: the app starts with
 * each before the core sends it, and before a kept value replaces it. */
export const initialsOf = (surface: Surface) =>
  surface.states.flatMap((value) =>
    value.initial === undefined || value.initial === emptyJson[value.type.kind]
      ? []
      : [[value, value.initial] as const],
  );
