// How the surface's names become names in Swift, Kotlin, C# and Rust, and the checks that keep two of them from
// becoming one there.
import type { ts } from "../syntax.ts";
import { fail } from "./problems.ts";
import type { Fn, Stream, Value } from "./types.ts";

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

/** A union case's type name in Kotlin, C# and Rust; Swift's is identifier(tag). */
export function caseName(tag: string): string {
  const id = identifier(tag);
  return id.startsWith("_") ? `Case${id.slice(1)}` : upper(id);
}

/** Refuses a field, parameter or export name that some language can't write as it is. */
export function checkName(name: string, at: ts.Node): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    fail(
      at,
      "surface-name",
      `${name} can't be a name in Swift, Kotlin, C# and Rust: use letters, digits and _, not starting with a digit`,
    );
}

/** Refuses values that become the same case in some language, such as "a-b" and "aB". */
export function checkCases(values: string[], of: string, at: ts.Node): void {
  for (const form of [identifier, caseName, pascal]) {
    const seen = new Map<string, string>();
    for (const value of values) {
      const named = form(value);
      const other = seen.get(named);
      if (other !== undefined)
        fail(
          at,
          "surface-case-names",
          `${JSON.stringify(other)} and ${JSON.stringify(value)} in ${of} both become ${named} in the generated APIs; change one`,
        );
      seen.set(named, value);
    }
  }
}

/** What the generated classes keep for themselves, by holder. */
const reserved = {
  core: ["engine", "receive", "preview", "runBackground", "setActive", "new", "withHandlers"],
  model: ["engine", "model", "receive", "preview", "close", "dispose", "open"],
};

/** The same in camel, snake and Pascal case: the key two names would share in some language. */
const key = (name: string) => name.replaceAll("_", "").toLowerCase();

/**
 * Refuses a value, event or function whose name, or a member generated from it, is another's or one the generated
 * classes use: Rust writes an input's setter as set_x and a function's status as x_status, Swift keeps xValue beside x.
 */
export function checkMembers(
  holder: keyof typeof reserved,
  members: { values: Value[]; events: Stream[]; functions: Fn[] },
  at: (name: string) => ts.Node,
): void {
  // "" marks a name the generated classes use.
  const taken = new Map<string, string>(reserved[holder].map((name) => [key(name), ""]));
  const made = (name: string, extras: string[]) => {
    for (const each of [name, ...extras]) {
      const owner = taken.get(key(each));
      if (owner === undefined) {
        taken.set(key(each), name);
        continue;
      }
      const used = each === name ? name : `${each}, which ${name} makes,`;
      fail(
        at(name),
        "surface-member-name",
        owner === ""
          ? `${used} is a name the generated classes use; rename ${name}`
          : `${name} and ${owner} become the same name, ${each}, in the generated APIs; rename one`,
      );
    }
  };
  for (const value of members.values)
    made(value.name, [
      `${value.name}Value`,
      `${value.name}Sync`,
      ...(value.role === "input" ? [`set${upper(value.name)}`] : []),
    ]);
  for (const value of members.events) made(value.name, [`${value.name}Events`]);
  for (const fn of members.functions) made(fn.name, [`${fn.name}Status`]);
}
