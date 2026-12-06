export type TypeRef =
  | { kind: "string" | "number" | "int" | "boolean" }
  | { kind: "array" | "map" | "optional"; of: TypeRef }
  | { kind: "named"; name: string };

export type Field = { name: string; type: TypeRef; docs: string };

export type Struct = { kind: "struct"; name: string; docs: string; fields: Field[] };
export type Enum = { kind: "enum"; name: string; docs: string; cases: string[] };
/** A union of object types told apart by a string `type` field: a Swift enum with associated values, a Kotlin sealed interface. */
export type Union = { kind: "union"; name: string; docs: string; cases: UnionCase[] };
export type UnionCase = { tag: string; name: string; docs: string; fields: Field[] };
export type Named = Struct | Enum | Union;

export type Calls = "latest" | "queue" | "parallel";
/** nullable: null is one of its values. Hosts send a missing value as null, which the core reads as undefined where it isn't. */
export type Param = { name: string; type: TypeRef; optional: boolean; nullable: boolean };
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
/**
 * A state the core sets, an input the app sets too, or a value derived from others. sample is the JSON previews show,
 * when the core gives one; initial is a state's own value as JSON, when it was made with a literal, which the app
 * starts with before the core sends it.
 */
export type Value = {
  name: string;
  docs: string;
  type: TypeRef;
  role: "state" | "input" | "derived";
  keep: boolean;
  private?: true;
  sample?: string;
  initial?: string;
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
