// Reads a core's public surface with the TypeScript checker: its exported functions, values, screen models and grants,
// the native interfaces it calls, and the types they use.
import {
  docsOf,
  hasTag,
  isArrayLiteralExpression,
  isAsExpression,
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParameter,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isStringLiteral,
  isVariableDeclaration,
  position,
  ts,
} from "./syntax.ts";

export type TypeRef =
  | { kind: "string" | "number" | "int" | "boolean" }
  | { kind: "array" | "map" | "optional"; of: TypeRef }
  | { kind: "named"; name: string };

export type Field = { name: string; type: TypeRef; docs: string };

export type Named =
  | { kind: "struct"; name: string; docs: string; fields: Field[] }
  | { kind: "enum"; name: string; docs: string; cases: string[] }
  /** A union of object types told apart by a string `type` field: a Swift enum with associated values, a Kotlin sealed interface. */
  | {
      kind: "union";
      name: string;
      docs: string;
      cases: { tag: string; name: string; docs: string; fields: Field[] }[];
    };

export type Calls = "latest" | "queue" | "parallel";
export type Param = { name: string; type: TypeRef; optional: boolean };
/** A call the app makes. calls is how repeated calls behave; budget is its turn budget in ms when it declared one; a replay one runs again after a dev reload. */
export type Fn = {
  name: string;
  docs: string;
  params: Param[];
  returns: TypeRef | null;
  calls: Calls;
  budget: number | null;
  replay?: true;
};
/** A state the core sets, an input the app sets too, or a value derived from others. sample is the JSON previews show, when the core gives one. */
export type Value = {
  name: string;
  docs: string;
  type: TypeRef;
  role: "state" | "input" | "derived";
  keep: boolean;
  private?: true;
  sample?: string;
};
export type Stream = { name: string; docs: string; type: TypeRef };
/** A screen model: the function that opens one, and what each has. */
export type Model = {
  name: string;
  className: string;
  docs: string;
  params: Param[];
  values: Value[];
  events: Stream[];
  functions: Fn[];
};
/** A native interface's method: a call the app answers, a notice it needn't, or a stream it keeps feeding. */
export type NativeMethod = {
  name: string;
  docs: string;
  params: Param[];
  kind: "call" | "notice" | "stream";
  returns: TypeRef | null;
};
export type Native = { id: string; interfaceName: string; docs: string; methods: NativeMethod[] };
export type Grant = { text: string; development: boolean; line: number };

export type Surface = {
  types: Named[];
  functions: Fn[];
  states: Value[];
  events: Stream[];
  models: Model[];
  natives: Native[];
  grants: Grant[];
  /** The file each named type and native interface is declared in. */
  where: Record<string, string>;
};

/** A problem at a line of the core, with what to write instead when its source says. */
export type Problem = {
  file: string;
  line: number;
  column: number;
  message: string;
  id: string;
  fix?: string;
};

/** Problems as compilers print them, each fix under its line. */
export function describe(problems: Problem[], severity: "error" | "warning" = "error"): string {
  return problems
    .map(
      (problem) =>
        `${problem.file}:${problem.line}:${problem.column}: ${severity}: ${problem.message}${problem.fix ? `\n  fix: ${problem.fix}` : ""}`,
    )
    .join("\n");
}

export class SurfaceError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(describe(problems));
    this.problems = problems;
  }
}

/** Whether a symbol is tscore's own, not one of the core's that has the same name. */
const isTscore = (symbol: ts.Symbol | undefined) =>
  !!symbol?.declarations.some((declaration) =>
    /\/(tscore|create-tscore)\/src\/[^/]+\.ts$/.test(ts.getSourceFileOfNode(declaration).fileName),
  );

const nameOf = ts.symbolName;

/** What crosses in place of JavaScript's own types. */
const insteadOf: Record<string, string> = {
  Date: "the time in ms since 1970 as a number",
  Uint8Array: "the bytes as a base64 string",
  Map: "a Record, such as Record<string, number>",
  Set: "an array",
  Promise: "its value, from an async function",
};

const inPackage = (node: ts.Node) =>
  ts.getSourceFileOfNode(node).fileName.includes("/node_modules/");

export function readSurface(program: ts.Program, entry: string): Surface {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  if (!source) throw new Error(`${entry} isn't part of the program`);
  const module = checker.getSymbolAtLocation(source);
  const named = new Map<string, Named | null>();
  const surface: Surface = {
    types: [],
    functions: [],
    states: [],
    events: [],
    models: [],
    natives: [],
    grants: [],
    where: {},
  };
  const declared = (name: string, symbol: ts.Symbol | undefined) => {
    const declaration = symbol?.declarations[0];
    if (declaration) surface.where[name] = ts.getSourceFileOfNode(declaration).fileName;
  };
  let budgets = new Map<string, number>();

  const fail = (node: ts.Node, id: string, message: string): never => {
    throw new SurfaceError([{ ...position(node), message, id }]);
  };
  const problems: Problem[] = [];
  /** Reads one part of the surface, so a problem in it doesn't hide the problems in the rest. */
  const each = (read: () => void) => {
    try {
      read();
    } catch (error) {
      if (!(error instanceof SurfaceError)) throw error;
      problems.push(...error.problems);
    }
  };

  const docs = docsOf;
  const isInt = (symbol: ts.Symbol) => hasTag(symbol, "int");
  const propertiesOf = (type: ts.Type) => checker.getPropertiesOfType(type);
  const callsOfType = (type: ts.Type) => checker.getSignaturesOfType(type, ts.SignatureKind.Call);
  const returnOf = (signature: ts.Signature) => checker.getReturnTypeOfSignature(signature)!;
  const argumentOf = (type: ts.Type) => checker.getTypeArguments(type as ts.TypeReference)[0]!;

  /** The value a Promise from the lib resolves to. */
  const promised = (type: ts.Type): ts.Type | undefined => {
    const symbol = type.getSymbol();
    const fromLib = symbol?.declarations.some((declaration) =>
      program.isSourceFileDefaultLibrary(ts.getSourceFileOfNode(declaration)),
    );
    return symbol && nameOf(symbol) === "Promise" && fromLib && type.isTypeReference()
      ? argumentOf(type)
      : undefined;
  };

  const textOf = (type: ts.Type) => {
    const text = checker.typeToString(type);
    return text.length > 100 ? `${text.slice(0, 100)}…` : text;
  };

  const fieldsOf = (type: ts.Type, at: ts.Node, skip?: string): Field[] =>
    propertiesOf(type)
      .filter((property) => nameOf(property) !== skip)
      .map((property) => {
        const declaration = property.valueDeclaration ?? at;
        const name = nameOf(property);
        const read = checker.getTypeOfSymbolAtLocation(property, declaration);
        try {
          const own = inPackage(declaration) && !inPackage(at) ? at : declaration;
          return { name, type: typeRef(read, own, isInt(property)), docs: docs(property) };
        } catch (error) {
          // A problem in a package's type shows at the core's own line, so it says where in the type it is.
          if (!(error instanceof SurfaceError) || !inPackage(declaration)) throw error;
          throw new SurfaceError(
            error.problems.map((problem) => ({
              ...problem,
              message: `${name}: ${problem.message}`,
            })),
          );
        }
      });

  const tagOf = (type: ts.Type): string | null => {
    const tag = checker.getPropertyOfType(type, "type");
    if (!tag || !(type.flags & ts.TypeFlags.Object)) return null;
    const tagType = checker.getTypeOfSymbol(tag);
    return tagType?.isStringLiteralType() ? tagType.value : null;
  };

  const typeRef = (type: ts.Type, at: ts.Node, int = false): TypeRef => {
    if (type.flags & ts.TypeFlags.String) return { kind: "string" };
    if (type.flags & ts.TypeFlags.Number) return { kind: int ? "int" : "number" };
    if (type.flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral))
      return { kind: "boolean" };
    if (type.flags & ts.TypeFlags.Union) {
      const types = type.getTypes();
      const present = types.filter(
        (t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
      );
      if (present.length < types.length) {
        if (present.length === 1) return { kind: "optional", of: typeRef(present[0]!, at, int) };
        // The union without null and undefined, which keeps the alias it was declared with.
        const inner = checker.getNonNullableType(type);
        const alias =
          (inner?.isUnionType() && inner.getTypes().length === present.length
            ? inner.getAliasSymbol()
            : undefined) ?? type.getAliasSymbol();
        return {
          kind: "optional",
          of: present.every((t) => t.flags & ts.TypeFlags.BooleanLiteral)
            ? { kind: "boolean" }
            : unionRef(present, alias, at),
        };
      }
      if (types.every((t) => t.flags & ts.TypeFlags.BooleanLiteral)) return { kind: "boolean" };
      return unionRef(types, type.getAliasSymbol(), at);
    }
    if (checker.isArrayType(type)) return { kind: "array", of: typeRef(argumentOf(type), at, int) };
    const index = checker
      .getIndexInfosOfType(type)
      .find((info) => info.keyType.flags & ts.TypeFlags.String);
    if (index && propertiesOf(type).length === 0)
      return { kind: "map", of: typeRef(index.type, at, int) };
    if (type.flags & ts.TypeFlags.Object) {
      if (callsOfType(type).length > 0)
        return fail(
          at,
          "surface-function-value",
          "a function can't cross to Swift and Kotlin; export it as its own function instead",
        );
      const symbol = type.getAliasSymbol() ?? type.getSymbol();
      const symbolName = symbol && nameOf(symbol);
      if (symbol && symbol.flags & ts.SymbolFlags.Class)
        return fail(
          at,
          "surface-class-instance",
          `${symbolName} is a class; return a plain object type instead, so it can cross as data`,
        );
      const builtIn = symbol?.declarations.some((declaration) =>
        program.isSourceFileDefaultLibrary(ts.getSourceFileOfNode(declaration)),
      );
      if (builtIn && symbolName && symbolName !== "__type" && !type.getAliasSymbol())
        return fail(
          at,
          "surface-type",
          `${symbolName} doesn't cross to Swift and Kotlin; send ${insteadOf[symbolName] ?? "a plain object with the fields they need"}`,
        );
      const name =
        symbolName && symbolName !== "__type" && symbolName !== "__object" && !builtIn
          ? symbolName
          : undefined;
      if (!name)
        return fail(
          at,
          "surface-unnamed-type",
          `name the type ${textOf(type)} with a type alias or interface, so Swift and Kotlin can call it a struct`,
        );
      if (!named.has(name)) {
        named.set(name, null); // reserved, for types that refer to themselves
        declared(name, symbol);
        named.set(name, { kind: "struct", name, docs: docs(symbol), fields: fieldsOf(type, at) });
      }
      return { kind: "named", name };
    }
    return fail(at, "surface-type", `Swift and Kotlin have no type for ${textOf(type)}`);
  };

  /** A union's members in the order its alias writes them: TypeScript 7 orders a union's types by when it made them. */
  const asDeclared = (
    types: readonly ts.Type[],
    alias: ts.Symbol | undefined,
  ): readonly ts.Type[] => {
    const declaration = alias?.declarations.find(
      (node) => node.kind === ts.SyntaxKind.TypeAliasDeclaration,
    ) as ts.TypeAliasDeclaration | undefined;
    if (declaration?.type.kind !== ts.SyntaxKind.UnionType) return types;
    const written = (declaration.type as ts.UnionTypeNode).types.nodes.map((node) =>
      checker.getTypeFromTypeNode(node),
    );
    const same = (a: ts.Type | undefined, b: ts.Type) =>
      a === b || (!!a?.isStringLiteralType() && b.isStringLiteralType() && a.value === b.value);
    const rank = (type: ts.Type) => {
      const index = written.findIndex((candidate) => same(candidate, type));
      return index < 0 ? written.length : index;
    };
    return [...types].sort((a, b) => rank(a) - rank(b));
  };

  /** A union of string literals is an enum; a union of object types with a string `type` field is a tagged union. */
  const unionRef = (
    members: readonly ts.Type[],
    alias: ts.Symbol | undefined,
    at: ts.Node,
  ): TypeRef => {
    const types = asDeclared(members, alias);
    if (types.every((t) => t.isStringLiteralType())) {
      const name =
        (alias && nameOf(alias)) ??
        fail(
          at,
          "surface-unnamed-union",
          "name this union with a type alias, so Swift and Kotlin can call it an enum",
        );
      if (!named.has(name)) {
        declared(name, alias);
        named.set(name, {
          kind: "enum",
          name,
          docs: docs(alias),
          cases: types.map((t) => (t as ts.StringLiteralType).value),
        });
      }
      return { kind: "named", name };
    }
    const tags = types.map(tagOf);
    if (tags.every((tag) => tag !== null)) {
      const name =
        (alias && nameOf(alias)) ??
        fail(
          at,
          "surface-unnamed-union",
          "name this union with a type alias, so Swift and Kotlin can call it an enum with cases",
        );
      if (new Set(tags).size !== tags.length)
        fail(at, "surface-union-tags", `each case of ${name} needs its own type value`);
      if (!named.has(name)) {
        named.set(name, null);
        declared(name, alias);
        const cases = types.map((t, i) => ({
          tag: tags[i]!,
          name: caseName(tags[i]!),
          docs: docs(t.getAliasSymbol() ?? t.getSymbol()),
          fields: fieldsOf(t, at, "type"),
        }));
        named.set(name, { kind: "union", name, docs: docs(alias), cases });
      }
      return { kind: "named", name };
    }
    return fail(
      at,
      "surface-type",
      `Swift and Kotlin have no type for ${types.map(textOf).join(" | ")}; use string values, or objects that each have a different string type field`,
    );
  };

  const paramsOf = (signature: ts.Signature, at: ts.Node): Param[] =>
    signature.getParameters().map((parameter) => {
      const declaration = parameter.valueDeclaration ?? at;
      const optional = !!(
        isParameter(parameter.valueDeclaration) &&
        (parameter.valueDeclaration.questionToken || parameter.valueDeclaration.initializer)
      );
      let parameterType = checker.getTypeOfSymbolAtLocation(parameter, declaration);
      if (optional) parameterType = checker.getNonNullableType(parameterType) ?? parameterType;
      const ref = typeRef(parameterType, declaration, isInt(parameter));
      return {
        name: nameOf(parameter),
        type: optional && ref.kind !== "optional" ? { kind: "optional" as const, of: ref } : ref,
        optional,
      };
    });

  /** An async function, as the app calls it. Its mode comes from action(fn, { calls }) where it was made. */
  const asyncFn = (
    name: string,
    symbol: ts.Symbol,
    signature: ts.Signature,
    at: ts.Node,
    made: ts.Node | undefined,
  ): Fn => {
    const value =
      promised(returnOf(signature)) ??
      fail(
        at,
        "surface-sync-function",
        `${name} must be async: everything Swift and Kotlin call is async from the outside`,
      );
    const isVoid = value.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined);
    return {
      name,
      docs: docs(symbol),
      params: paramsOf(signature, at),
      returns: isVoid ? null : typeRef(value, at),
      ...actionOf(made),
      budget: null,
    };
  };

  /** What a value's kind is from its type: a tscore State, Input, Derived or Events. */
  const valueKind = (type: ts.Type): "State" | "Input" | "Derived" | "Events" | null => {
    const symbol = type.getSymbol() ?? type.getAliasSymbol();
    if (!isTscore(symbol)) return null;
    const name = nameOf(symbol!);
    return name === "State" || name === "Input" || name === "Derived" || name === "Events"
      ? name
      : null;
  };

  const valueOf = (
    name: string,
    symbol: ts.Symbol,
    type: ts.Type,
    at: ts.Node,
    made: ts.Node | undefined,
  ): Value | Stream => {
    const kind = valueKind(type)!;
    const inner = typeRef(argumentOf(type), at);
    if (kind === "Events") return { name, docs: docs(symbol), type: inner };
    const role = kind === "Input" ? "input" : kind === "Derived" ? "derived" : "state";
    const options = optionsOf(made, 1);
    if (options.get("keep") === "true" && options.get("private") === "true")
      fail(at, "surface-keep-private", `${name} is private, so it can't be kept`);
    const sample = sampleOf(made);
    return {
      name,
      docs: docs(symbol),
      type: inner,
      role,
      keep: options.get("keep") === "true",
      ...(options.get("private") === "true" ? { private: true as const } : {}),
      ...(sample === undefined ? {} : { sample }),
    };
  };

  /** A screen model: a function that returns states, inputs, derived values, events and async functions. */
  const modelOf = (
    name: string,
    symbol: ts.Symbol,
    signature: ts.Signature,
    at: ts.Node,
  ): Model | null => {
    const returned = returnOf(signature);
    if (
      promised(returned) ||
      !(returned.flags & ts.TypeFlags.Object) ||
      callsOfType(returned).length > 0
    )
      return null;
    const model: Model = {
      name,
      className: `${name[0]!.toUpperCase()}${name.slice(1)}Model`,
      docs: docs(symbol),
      params: paramsOf(signature, at),
      values: [],
      events: [],
      functions: [],
    };
    for (const property of propertiesOf(returned)) {
      const declaration = property.valueDeclaration ?? at;
      const type = checker.getTypeOfSymbolAtLocation(property, declaration);
      const made = madeBy(declaration);
      const callSignature = callsOfType(type)[0];
      const propertyName = nameOf(property);
      if (callSignature) {
        const fn = asyncFn(propertyName, property, callSignature, declaration, made);
        if (fn.replay)
          fail(
            declaration,
            "surface-replay",
            "replay is for functions the core exports: a reload opens screen models again",
          );
        model.functions.push(fn);
      } else if (valueKind(type)) {
        const value = valueOf(propertyName, property, type, declaration, made);
        if ("role" in value) {
          if (value.keep)
            fail(
              declaration,
              "surface-keep-model",
              `${propertyName} is in a screen model, so it isn't kept; keep a state the core exports instead`,
            );
          model.values.push(value);
        } else model.events.push(value);
      } else
        fail(
          declaration,
          "surface-model-part",
          `${name} returns ${propertyName}, which isn't a state, input, derived value, events or async function`,
        );
    }
    return model;
  };

  /** The expression a value was made by: a const's initializer, or the one a shorthand property names. */
  const madeBy = (declaration: ts.Node): ts.Node | undefined => {
    if (isVariableDeclaration(declaration)) return declaration.initializer;
    if (isPropertyAssignment(declaration)) {
      if (isIdentifier(declaration.initializer))
        return madeBy(
          checker.getSymbolAtLocation(declaration.initializer)?.valueDeclaration ??
            declaration.initializer,
        );
      return declaration.initializer;
    }
    if (isShorthandPropertyAssignment(declaration)) {
      const target = checker.getShorthandAssignmentValueSymbol(declaration)?.valueDeclaration;
      return target ? madeBy(target) : undefined;
    }
    return declaration;
  };

  /** The literal options a tscore call was made with: state(x, { keep: true }), action(fn, { calls: "queue" }). */
  const optionsOf = (made: ts.Node | undefined, index: number): Map<string, string> => {
    const options = new Map<string, string>();
    if (!isCallExpression(made)) return options;
    const argument = made.arguments.nodes[index];
    if (!isObjectLiteralExpression(argument)) return options;
    for (const property of argument.properties.nodes) {
      if (
        !isPropertyAssignment(property) ||
        !isIdentifier(property.name) ||
        property.name.text === "sample"
      )
        continue;
      const value = property.initializer;
      if (value.kind === ts.SyntaxKind.TrueKeyword) options.set(property.name.text, "true");
      else if (value.kind === ts.SyntaxKind.FalseKeyword) options.set(property.name.text, "false");
      else if (isStringLiteral(value)) options.set(property.name.text, value.text);
      else
        fail(
          value,
          "surface-options",
          "write this option as a literal, so tscore build can read it",
        );
    }
    return options;
  };

  /** The sample a value was made with, as JSON: state(x, { sample: [...] }). It must be a literal, as previews read it without the core. */
  const sampleOf = (made: ts.Node | undefined): string | undefined => {
    if (!isCallExpression(made)) return undefined;
    const argument = made.arguments.nodes[1];
    if (!isObjectLiteralExpression(argument)) return undefined;
    const property = argument.properties.nodes.find(
      (p) => isPropertyAssignment(p) && isIdentifier(p.name) && p.name.text === "sample",
    ) as ts.PropertyAssignment | undefined;
    return property ? JSON.stringify(literal(property.initializer)) : undefined;
  };

  const literal = (node: ts.Expression): unknown => {
    if (isParenthesizedExpression(node) || isAsExpression(node) || isSatisfiesExpression(node))
      return literal(node.expression);
    if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (isNumericLiteral(node)) return Number(node.text);
    if (
      isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      isNumericLiteral(node.operand)
    )
      return -Number(node.operand.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (
      node.kind === ts.SyntaxKind.NullKeyword ||
      (isIdentifier(node) && node.text === "undefined")
    )
      return null;
    if (isArrayLiteralExpression(node))
      return node.elements.nodes.map((element) => literal(element));
    if (isObjectLiteralExpression(node))
      return Object.fromEntries(
        node.properties.nodes.map((p) => {
          if (!isPropertyAssignment(p) || !(isIdentifier(p.name) || isStringLiteral(p.name)))
            return fail(p, "surface-sample", "write each field of a sample as name: value");
          return [p.name.text, literal(p.initializer)];
        }),
      );
    return fail(
      node,
      "surface-sample",
      "a sample is a literal (strings, numbers, booleans, null, lists and objects), so previews can show it without the core",
    );
  };

  const actionOf = (made: ts.Node | undefined): { calls: Calls; replay?: true } => {
    if (
      !isCallExpression(made) ||
      !isIdentifier(made.expression) ||
      made.expression.text !== "action"
    )
      return { calls: "parallel" };
    const options = optionsOf(made, 1);
    const calls = options.get("calls") ?? "latest";
    if (calls !== "latest" && calls !== "queue" && calls !== "parallel")
      return fail(made, "surface-calls", `calls is latest, queue or parallel, not ${calls}`);
    return { calls, ...(options.get("replay") === "true" ? { replay: true } : {}) };
  };

  /** A native<T>("id") call's interface. */
  const nativeOf = (call: ts.CallExpression): Native => {
    const id = call.arguments.nodes[0];
    if (!isStringLiteral(id))
      return fail(
        call,
        "native-name",
        'name the native interface with a string, like native<Device>("device")',
      );
    const typeArgument = call.typeArguments?.nodes[0];
    if (!typeArgument)
      return fail(
        call,
        "native-type",
        `give native() its interface, like native<Device>("${id.text}")`,
      );
    const type = checker.getTypeFromTypeNode(typeArgument);
    const symbol = type && (type.getAliasSymbol() ?? type.getSymbol());
    if (!type || !symbol || !(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)))
      return fail(
        typeArgument,
        "native-type",
        "a native interface is an interface type, like interface Device { ... }",
      );
    const methods = propertiesOf(type).map((property): NativeMethod => {
      const declaration = property.valueDeclaration ?? typeArgument;
      const name = nameOf(property);
      const signature =
        callsOfType(checker.getTypeOfSymbolAtLocation(property, declaration))[0] ??
        fail(declaration, "native-method", `${name} needs to be a method`);
      const returned = returnOf(signature);
      const value = promised(returned);
      const params = paramsOf(signature, declaration);
      if (value) {
        const isVoid = value.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined);
        return {
          name,
          docs: docs(property),
          params,
          kind: "call",
          returns: isVoid ? null : typeRef(value, declaration),
        };
      }
      if (returned.flags & ts.TypeFlags.Void)
        return { name, docs: docs(property), params, kind: "notice", returns: null };
      const stream = returned.getSymbol() ?? returned.getAliasSymbol();
      if (stream && nameOf(stream) === "Stream" && isTscore(stream))
        return {
          name,
          docs: docs(property),
          params,
          kind: "stream",
          returns: typeRef(argumentOf(returned), declaration),
        };
      return fail(
        declaration,
        "native-method",
        `${name} returns a Promise (a call the app answers), void (a notice) or a Stream (values the app keeps sending)`,
      );
    });
    declared(nameOf(symbol), symbol);
    return { id: id.text, interfaceName: nameOf(symbol), docs: docs(symbol), methods };
  };

  for (const call of nativeCalls(program, checker))
    each(() => {
      const native = nativeOf(call.node);
      const known = surface.natives.find((other) => other.id === native.id);
      if (known && known.interfaceName !== native.interfaceName)
        fail(call.node, "native-name", `native("${native.id}") is already ${known.interfaceName}`);
      if (!known) surface.natives.push(native);
    });

  for (const [name, exported] of module ? exportsOf(checker, module) : [])
    each(() => {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const declaration = symbol.valueDeclaration;
      if (!declaration) return; // a type: written when a function or value uses it
      if (name === "receive") return;
      const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      const made = madeBy(declaration);

      if (name === "grants") {
        surface.grants = readGrants(declaration, fail);
        return;
      }
      if (name === "budgets") {
        budgets = readBudgets(declaration, fail);
        return;
      }
      if (
        isCallExpression(made) &&
        isIdentifier(made.expression) &&
        made.expression.text === "native"
      )
        return;

      const signature = callsOfType(type)[0];
      if (signature) {
        const model = modelOf(name, exported, signature, declaration);
        if (model) surface.models.push(model);
        else surface.functions.push(asyncFn(name, exported, signature, declaration, made));
        return;
      }

      if (valueKind(type)) {
        const value = valueOf(name, exported, type, declaration, made);
        if ("role" in value) surface.states.push(value);
        else surface.events.push(value);
        return;
      }

      fail(
        declaration,
        "surface-unsupported-export",
        `${name} is exported, but Swift and Kotlin can only see async functions, screen models, state(), input(), derived() and events(); stop exporting it or wrap it in one of those`,
      );
    });

  for (const [name, ms] of budgets) {
    const fn = surface.functions.find((candidate) => candidate.name === name);
    if (!fn)
      problems.push({
        file: entry,
        line: 1,
        column: 1,
        message: `budgets names ${name}, which isn't an exported async function`,
        id: "budget-name",
      });
    else fn.budget = ms;
  }
  if (problems.length > 0)
    throw new SurfaceError(
      problems.sort(
        (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column,
      ),
    );

  surface.types = [...named.values()].filter((type): type is Named => type !== null);
  return surface;
}

/** A module's exports, as getExportsOfModule gave them: its own, then each export * one it doesn't shadow. */
function exportsOf(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  seen = new Set<ts.Symbol>(),
): Map<string, ts.Symbol> {
  const exports = new Map<string, ts.Symbol>();
  if (seen.has(module)) return exports;
  seen.add(module);
  const star = module.getExports().get(ts.InternalSymbolName.ExportStar as ts.__String);
  for (const symbol of module.getExports().values())
    if (symbol !== star) exports.set(nameOf(symbol), symbol);
  for (const declaration of star?.declarations ?? []) {
    const target =
      isExportDeclaration(declaration) && declaration.moduleSpecifier
        ? checker.getSymbolAtLocation(declaration.moduleSpecifier)
        : undefined;
    for (const [name, symbol] of target ? exportsOf(checker, target, seen) : [])
      if (name !== "default" && !exports.has(name)) exports.set(name, symbol);
  }
  return exports;
}

/** Each call to tscore's native() in the core's own files, outside node_modules. */
export function nativeCalls(
  program: ts.Program,
  checker = program.getTypeChecker(),
): { node: ts.CallExpression; file: string; id: string }[] {
  const found: { node: ts.CallExpression; file: string; id: string }[] = [];
  for (const file of program.getSourceFiles()) {
    if (
      file.isDeclarationFile ||
      file.fileName.includes("/node_modules/") ||
      program.isSourceFileDefaultLibrary(file)
    )
      continue;
    ts.walkPreorder(file, (node) => {
      if (
        !isCallExpression(node) ||
        !isIdentifier(node.expression) ||
        node.expression.text !== "native"
      )
        return;
      const declaration = checker.getSymbolAtLocation(node.expression);
      const target =
        declaration && declaration.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(declaration)
          : declaration;
      if (!isTscore(target)) return;
      const id = node.arguments.nodes[0];
      found.push({ node, file: file.fileName, id: isStringLiteral(id) ? id.text : "" });
    });
  }
  return found;
}

function caseName(tag: string): string {
  const camel = tag.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) =>
    (next ?? "").toUpperCase(),
  );
  return /^[A-Za-z]/.test(camel) ? camel[0]!.toUpperCase() + camel.slice(1) : `Case${camel}`;
}

function readGrants(
  declaration: ts.Node,
  fail: (node: ts.Node, id: string, message: string) => never,
): Grant[] {
  const value = isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  const list = isAsExpression(value) ? value.expression : value;
  if (!isArrayLiteralExpression(list) || !list.elements.nodes.every(isStringLiteral))
    return fail(
      declaration,
      "grant-shape",
      'grants must be a list of strings, like ["net.fetch https://api.example.com"]',
    );
  const file = ts.getSourceFileOfNode(declaration);
  return list.elements.nodes.map((element) => {
    const end = file.text.indexOf("\n", element.end);
    const rest = file.text.slice(element.end, end < 0 ? undefined : end);
    return {
      text: (element as ts.StringLiteral).text,
      development: /\/\/\s*development\b/.test(rest),
      line: position(element).line,
    };
  });
}

/** Turn budgets in ms per function, up to 10 s: export const budgets = { importBackup: 1000 }. */
function readBudgets(
  declaration: ts.Node,
  fail: (node: ts.Node, id: string, message: string) => never,
): Map<string, number> {
  const value = isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  const object = isAsExpression(value) ? value.expression : value;
  if (!isObjectLiteralExpression(object))
    return fail(
      declaration,
      "budget-shape",
      "budgets is an object of function names and ms, like { importBackup: 1000 }",
    );
  const budgets = new Map<string, number>();
  for (const property of object.properties.nodes) {
    if (
      !isPropertyAssignment(property) ||
      !isIdentifier(property.name) ||
      !isNumericLiteral(property.initializer)
    )
      return fail(property, "budget-shape", "write each budget as name: ms");
    const ms = Number(property.initializer.text);
    if (ms > 10000)
      fail(
        property.initializer,
        "budget-ceiling",
        "a turn budget is at most 10000 ms; split longer work with scheduler.yield()",
      );
    budgets.set(property.name.text, ms);
  }
  return budgets;
}
