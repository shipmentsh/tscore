import { docsOf, hasTag, ts } from "../syntax.ts";
import { callOptions, initialOf, sampleOf } from "./literals.ts";
import { fail } from "./problems.ts";
import { argumentOf, isTscore, type Reader } from "./reader.ts";
import { typeRef } from "./type-ref.ts";
import type { Stream, Value } from "./types.ts";

const kinds = ["State", "Input", "Derived", "Events"] as const;

/** What a value's kind is from its type: a tscore State, Input, Derived or Events. */
export function valueKind(type: ts.Type): (typeof kinds)[number] | null {
  const symbol = type.getSymbol() ?? type.getAliasSymbol();
  if (!isTscore(symbol)) return null;
  return kinds.find((kind) => kind === ts.symbolName(symbol!)) ?? null;
}

/** A state, input or derived value, or events, read from its type and the options it was made with. */
export function valueOf(
  reader: Reader,
  name: string,
  symbol: ts.Symbol,
  type: ts.Type,
  at: ts.Node,
  made: ts.Node | undefined,
): Value | Stream {
  const kind = valueKind(type)!;
  const inner = typeRef(reader, argumentOf(reader, type), at, hasTag(symbol, "int"));
  if (kind === "Events") return { name, docs: docsOf(symbol), type: inner };
  const role = kind === "Input" ? "input" : kind === "Derived" ? "derived" : "state";
  const options = callOptions(made, 1);
  const keep = options.get("keep") === "true";
  const isPrivate = options.get("private") === "true";
  if (keep && isPrivate)
    fail(at, "surface-keep-private", `${name} is private, so it can't be kept`);
  const initial = role === "state" ? initialOf(reader, made) : undefined;
  const sample = sampleOf(reader, made) ?? initial;
  return {
    name,
    docs: docsOf(symbol),
    type: inner,
    role,
    keep,
    ...(isPrivate ? { private: true as const } : {}),
    ...(sample === undefined ? {} : { sample }),
    ...(initial === undefined ? {} : { initial }),
  };
}
