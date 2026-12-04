// What the generators share: names, docs, and the parts of the surface each language writes.
import type { Fn, Stream, Surface, TypeRef, Value } from "../surface/types.ts";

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

/** A name as an identifier in camel case, with an underscore in front when it can't start one. */
export function identifier(value: string): string {
  const camel = value.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) =>
    (next ?? "").toUpperCase(),
  );
  return /^[A-Za-z_]/.test(camel) ? camel : `_${camel}`;
}

export const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);

export const pascal = (name: string) =>
  identifier(name).replace(/^_?([a-z])/, (_, letter: string) => letter.toUpperCase());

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
