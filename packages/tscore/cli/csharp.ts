import { identifier } from "./generate.ts";
// Writes a core's C# API for WinUI 3 (or WPF): records, a class for the core and one per screen model whose properties
// raise PropertyChanged on the UI thread, async methods each with an ActionStatus, and an interface per native interface.
import type {
  Field,
  Fn,
  Model,
  Named,
  Native,
  Param,
  Stream,
  Surface,
  TypeRef,
  Value,
} from "./surface.ts";

const keywords = new Set([
  "abstract",
  "as",
  "base",
  "bool",
  "break",
  "byte",
  "case",
  "catch",
  "char",
  "checked",
  "class",
  "const",
  "continue",
  "decimal",
  "default",
  "delegate",
  "do",
  "double",
  "else",
  "enum",
  "event",
  "explicit",
  "extern",
  "false",
  "finally",
  "fixed",
  "float",
  "for",
  "foreach",
  "goto",
  "if",
  "implicit",
  "in",
  "int",
  "interface",
  "internal",
  "is",
  "lock",
  "long",
  "namespace",
  "new",
  "null",
  "object",
  "operator",
  "out",
  "override",
  "params",
  "private",
  "protected",
  "public",
  "readonly",
  "ref",
  "return",
  "sbyte",
  "sealed",
  "short",
  "sizeof",
  "stackalloc",
  "static",
  "string",
  "struct",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "uint",
  "ulong",
  "unchecked",
  "unsafe",
  "ushort",
  "using",
  "virtual",
  "void",
  "volatile",
  "while",
]);

const pascal = (name: string) =>
  identifier(name).replace(/^_?([a-z])/, (_, letter: string) => letter.toUpperCase());
const local = (name: string) => (keywords.has(name) ? `@${name}` : name);
const field = (name: string) => `_${identifier(name)}`;

const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function comment(text: string, indent: string): string {
  return text
    ? `${indent}/// <summary>${xml(text).split("\n").join(`\n${indent}/// `)}</summary>\n`
    : "";
}

type Holder = { values: Value[]; events: Stream[]; functions: Fn[] };

export function csharpFile(
  surface: Surface,
  options: {
    name: string;
    className: string;
    namespace: string;
    grants: string[];
    source: string;
    dev?: { folder: string; parts: Record<string, string> };
  },
): string {
  const { name, className } = options;
  const json = `${className}Json`;
  const enums = new Set(
    surface.types.filter((type) => type.kind === "enum").map((type) => type.name),
  );
  const used = new Map<string, TypeRef>();
  const use = (type: TypeRef) => {
    used.set(typeName(type, enums), type);
    if (type.kind === "array" || type.kind === "map" || type.kind === "optional") use(type.of);
  };
  const useHolder = (holder: Holder) => {
    for (const fn of holder.functions) {
      fn.params.forEach((p) => use(paramType(p)));
      if (fn.returns) use(fn.returns);
    }
    holder.values.forEach((value) => use(valueType(value.type)));
    holder.events.forEach((value) => use(value.type));
  };
  useHolder({ values: surface.states, events: surface.events, functions: surface.functions });
  for (const model of surface.models) {
    useHolder(model);
    model.params.forEach((p) => use(paramType(p)));
  }
  for (const method of surface.natives.flatMap((native) => native.methods)) {
    method.params.forEach((p) => use(p.type));
    if (method.returns) use(method.returns);
  }
  for (const type of surface.types) use({ kind: "named", name: type.name });
  use({ kind: "string" });

  const budgets = surface.functions
    .filter((fn) => fn.budget !== null)
    .map((fn) => `["${fn.name}"] = ${fn.budget}`);
  const kept = surface.states.filter((value) => value.keep);
  const natives = surface.natives.map(
    (native) => `I${native.interfaceName} ${local(identifier(native.id))}`,
  );
  const core = `${members({ values: surface.states, events: surface.events, functions: surface.functions }, "0")}

  /// <summary>Starts the core on its own thread. Make one when the app starts, on the UI thread, and share it with every window.</summary>
  public ${className}(${[...natives, "Handlers? handlers = null"].join(", ")})
  {
    engine = new Engine("${name}", [${options.grants.map((grant) => JSON.stringify(grant)).join(", ")}], handlers ?? new Handlers(), new NativeCore("${name}", typeof(${className}).Assembly), new Dictionary<string, long> { ${budgets.join(", ")} }, [${kept.map((value) => `"${value.name}"`).join(", ")}]);
${surface.natives.map((native) => `${provide(native, json)}\n`).join("")}    engine.Listen(0, Receive);
${
  options.dev
    ? `#if DEBUG
    engine.ServeControl();
    engine.Start(${JSON.stringify(options.dev.folder)}, new Dictionary<string, string> { ${Object.entries(
      options.dev.parts,
    )
      .map(([part, digest]) => `["${part}"] = "${digest}"`)
      .join(", ")} });
#else
    engine.Start();
#endif`
    : "    engine.Start();"
}
  }
${surface.models
  .map(
    (model) => `
${comment(model.docs, "  ")}  /// <summary>Make it on the UI thread, and dispose of it when the screen goes.</summary>
  public ${model.className} ${pascal(model.name)}(${model.params.map(param).join(", ")}) => new(engine, ${args(model.params)});`,
  )
  .join("\n")}

  /// <summary>Wakes the core for a background task it declared with background(name, ...), from a scheduled task or a push.</summary>
  public Task RunBackgroundAsync(string task, TimeSpan within) => engine.RunBackgroundAsync(task, within);

  /// <summary>Tells the core when the app's window is hidden or shown, from its VisibilityChanged.</summary>
  public void SetActive(bool active) => engine.SetActive(active);

${common({ values: surface.states, events: surface.events, functions: surface.functions }, json)}`;

  return `// Generated by tscore from ${options.source}. Do not edit.
#nullable enable
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Threading;
using System.Threading.Tasks;
using TSCore;

namespace ${options.namespace};

${[...surface.types.map(csharpType), ...surface.natives.map(nativeInterface)].join("\n\n")}

/// <summary>Values are read strictly: a missing field, a wrong type or an unknown field fails, and the last good value stays.</summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true, AllowOutOfOrderMetadataProperties = true)]
${[...used.keys()].map((type) => `[JsonSerializable(typeof(${type}))]`).join("\n")}
internal sealed partial class ${json} : JsonSerializerContext
{
  /// <summary>Escapes only what JSON needs, so quotes and non-ASCII text stay short: the core reads it, not a browser.</summary>
  private static ${json} Wire => field ??= new(new JsonSerializerOptions(Default.Options) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });

  internal static JsonTypeInfo<T> Info<T>() => (JsonTypeInfo<T>)Wire.GetTypeInfo(typeof(T))!;
}

public sealed partial class ${className} : INotifyPropertyChanged
{
${core}
}
${surface.models.map((model) => modelClass(model, json)).join("")}`;
}

/** A screen model: it opens in the core when made, and closes when disposed. */
function modelClass(model: Model, json: string): string {
  return `
${comment(model.docs, "")}public sealed partial class ${model.className} : INotifyPropertyChanged, IDisposable
{
${members(model, "model")}

  private readonly long model;

  internal ${model.className}(Engine engine, string arguments)
  {
    this.engine = engine;
    model = engine.Open("${model.name}", arguments, Receive);
  }

  /// <summary>The screen went: the core stops this model.</summary>
  public void Dispose() => engine.Release(model);

${common(model, json)}
}
`;
}

/** A holder's values as properties, its events, and its actions with their statuses. */
function members(holder: Holder, model: string): string {
  const values = holder.values.map((value) => {
    const type = csharp(valueType(value.type));
    const backing = `  private ${type} ${field(value.name)}${zero(value.type)};`;
    if (value.role !== "input")
      return `${backing}\n${comment(value.docs, "  ")}  public ${type} ${pascal(value.name)} => ${field(value.name)};`;
    return `${backing}
  private readonly InputSync ${field(value.name)}Sync = new();
${comment(value.docs, "  ")}  /// <summary>Changes at once on this side and is sent to the core, whose echo is ignored.</summary>
  public ${type} ${pascal(value.name)}
  {
    get => ${field(value.name)};
    set
    {
      if (EqualityComparer<${type}>.Default.Equals(${field(value.name)}, value)) return;
      ${field(value.name)} = value;
      Changed();
      ${field(value.name)}Sync.Send(engine.SetInput("${value.name}", Encode(value), ${model}));
    }
  }`;
  });
  const events = holder.events.map(
    (value) =>
      `${comment(value.docs, "  ")}  public CoreEvents<${csharp(value.type)}> ${pascal(value.name)} { get; } = new();`,
  );
  const actions = holder.functions.map((fn) => action(fn, model));
  return [
    "  public event PropertyChangedEventHandler? PropertyChanged;",
    "  private readonly Engine engine;",
    ...values,
    ...events,
    ...actions,
  ].join("\n\n");
}

/** An action: an async method, and its status beside it. */
function action(fn: Fn, model: string): string {
  const call = `await engine.CallAsync("${fn.name}", ${args(fn.params)}, ${model})`;
  const status = `${pascal(fn.name)}Status`;
  const method =
    fn.returns === null
      ? `public Task ${pascal(fn.name)}Async(${fn.params.map(param).join(", ")}) => ${status}.Track(async () => { ${call}; });`
      : `public Task<${csharp(fn.returns)}> ${pascal(fn.name)}Async(${fn.params.map(param).join(", ")}) => ${status}.Track(async () => Decode<${csharp(fn.returns)}>(${call}));`;
  return `  /// <summary>Whether ${pascal(fn.name)}Async is running, and how its last call failed.</summary>
  public ActionStatus ${status} { get; } = new();

${comment(fn.docs, "  ")}  ${method}`;
}

/** What the core and each model share: reading values, and raising PropertyChanged. */
function common(holder: Holder, json: string): string {
  const cases = [
    ...holder.values.map((value) => {
      const guard = value.role === "input" ? ` when ${field(value.name)}Sync.Accepts(echo)` : "";
      return `        case (Engine.ValueKind.State, "${value.name}")${guard}:\n          ${field(value.name)} = Decode<${csharp(valueType(value.type))}>(value);\n          Changed("${pascal(value.name)}");\n          break;`;
    }),
    ...holder.events.map(
      (value) =>
        `        case (Engine.ValueKind.Event, "${value.name}"):\n          ${pascal(value.name)}.Send(Decode<${csharp(value.type)}>(value));\n          break;`,
    ),
  ];
  return `  private static T Decode<T>(string value) => JsonSerializer.Deserialize(value, ${json}.Info<T>())!;

  private static string Encode<T>(T value) => JsonSerializer.Serialize(value, ${json}.Info<T>());

  private void Receive(Engine.ValueKind kind, string name, string value, long echo)
  {
    try
    {
      switch ((kind, name))
      {
${cases.join("\n")}
      }
    }
    catch (Exception error) when (error is JsonException or InvalidOperationException or NotSupportedException)
    {
      engine.Report(error, name);
    }
  }

  private void Changed([CallerMemberName] string property = "") => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(property));`;
}

function args(params: Param[]): string {
  return `Engine.Arguments(${params.map((p) => `Encode(${local(p.name)})`).join(", ")})`;
}

function param(p: Param): string {
  return `${csharp(paramType(p))} ${local(p.name)}${p.optional ? " = null" : ""}`;
}

const paramType = (p: Param): TypeRef => (p.optional ? { kind: "optional", of: p.type } : p.type);

/** A native interface: a call is an async method that can be cancelled, a notice returns nothing, a stream is an IAsyncEnumerable. */
function nativeInterface(native: Native): string {
  const methods = native.methods.map((method) => {
    const params = method.params.map((p) => `${csharp(p.type)} ${local(p.name)}`);
    if (method.kind === "notice")
      return `${comment(method.docs, "  ")}  void ${pascal(method.name)}(${params.join(", ")});`;
    const all = [...params, "CancellationToken cancellation"].join(", ");
    if (method.kind === "stream")
      return `${comment(method.docs, "  ")}  IAsyncEnumerable<${csharp(method.returns!)}> ${pascal(method.name)}(${all});`;
    return `${comment(method.docs, "  ")}  Task${method.returns ? `<${csharp(method.returns)}>` : ""} ${pascal(method.name)}Async(${all});`;
  });
  return `${comment(native.docs, "")}public interface I${native.interfaceName}\n{\n${methods.join("\n\n")}\n}`;
}

/** Hands each native call to the app's implementation, on the UI thread. */
function provide(native: Native, json: string): string {
  const value = local(identifier(native.id));
  const cases = native.methods.map((method) => {
    const params = method.params.map((p) => `arguments.Next(${json}.Info<${csharp(p.type)}>())`);
    if (method.kind === "notice")
      return `        case "${method.name}":\n          ${value}.${pascal(method.name)}(${params.join(", ")});\n          return NativeResult.None;`;
    const all = [...params, "cancellation"].join(", ");
    if (method.kind === "stream")
      return `        case "${method.name}":\n          return NativeResult.Stream(${value}.${pascal(method.name)}(${all}), ${json}.Info<${csharp(method.returns!)}>());`;
    if (method.returns === null)
      return `        case "${method.name}":\n          await ${value}.${pascal(method.name)}Async(${all});\n          return NativeResult.None;`;
    return `        case "${method.name}":\n          return NativeResult.Of(await ${value}.${pascal(method.name)}Async(${all}), ${json}.Info<${csharp(method.returns)}>());`;
  });
  return `    engine.Provide("${native.id}", async (method, arguments, cancellation) =>
    {
      switch (method)
      {
${cases.join("\n")}
        default:
          throw new CoreError("invalid", $"I${native.interfaceName} has no method {method}");
      }
    });`;
}

function csharpType(type: Named): string {
  if (type.kind === "enum") {
    const cases = type.cases
      .map((value) => `  [JsonStringEnumMemberName(${JSON.stringify(value)})] ${pascal(value)},`)
      .join("\n");
    return `${comment(type.docs, "")}[JsonConverter(typeof(JsonStringEnumConverter<${type.name}>))]\npublic enum ${type.name}\n{\n${cases}\n}`;
  }
  if (type.kind === "union") {
    const derived = type.cases
      .map((c) => `[JsonDerivedType(typeof(${type.name}.${c.name}), ${JSON.stringify(c.tag)})]`)
      .join("\n");
    const cases = type.cases
      .map(
        (c) =>
          `${comment(c.docs, "  ")}  public sealed record ${c.name}(${record(c.fields, "")}) : ${type.name};`,
      )
      .join("\n\n");
    return `${comment(type.docs, "")}[JsonPolymorphic(TypeDiscriminatorPropertyName = "type", UnknownDerivedTypeHandling = JsonUnknownDerivedTypeHandling.FailSerialization)]\n${derived}\npublic abstract record ${type.name}\n{\n  private ${type.name}() { }\n\n${cases}\n}`;
  }
  const docs = type.fields
    .filter((f) => f.docs)
    .map(
      (f) => `/// <param name="${pascal(f.name)}">${xml(f.docs).split("\n").join(" ")}</param>\n`,
    )
    .join("");
  return `${comment(type.docs, "")}${docs}public sealed record ${type.name}(${record(type.fields, "  ")});`;
}

/** A record's parameters: required ones first, optional ones defaulting to null, each named as in JSON. */
function record(fields: Field[], indent: string): string {
  const ordered = [
    ...fields.filter((f) => f.type.kind !== "optional"),
    ...fields.filter((f) => f.type.kind === "optional"),
  ];
  const params = ordered.map((f) => {
    const name =
      f.name[0]!.toLowerCase() + pascal(f.name).slice(1) === f.name
        ? ""
        : `[property: JsonPropertyName(${JSON.stringify(f.name)})] `;
    return `${indent}${name}${csharp(f.type)} ${pascal(f.name)}${f.type.kind === "optional" ? " = null" : ""}`;
  });
  return indent ? `\n${params.join(",\n")}` : params.join(", ");
}

function csharp(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return "string";
    case "number":
      return "double";
    case "int":
      return "long";
    case "boolean":
      return "bool";
    case "array":
      return `List<${csharp(type.of)}>`;
    case "map":
      return `Dictionary<string, ${csharp(type.of)}>`;
    case "optional":
      return `${csharp(type.of)}?`;
    case "named":
      return type.name;
  }
}

/** A value's C# type: a named type has no empty value, so it's null until the core sends its first. */
function valueType(type: TypeRef): TypeRef {
  return type.kind === "named" ? { kind: "optional", of: type } : type;
}

/** The type as typeof takes it: Nullable<T> for optional numbers, booleans and enums, no ? on reference types. */
function typeName(type: TypeRef, enums: Set<string>): string {
  switch (type.kind) {
    case "array":
      return `List<${typeName(type.of, enums)}>`;
    case "map":
      return `Dictionary<string, ${typeName(type.of, enums)}>`;
    case "optional": {
      const value =
        ["number", "int", "boolean"].includes(type.of.kind) ||
        (type.of.kind === "named" && enums.has(type.of.name));
      return `${typeName(type.of, enums)}${value ? "?" : ""}`;
    }
    default:
      return csharp(type);
  }
}

function zero(type: TypeRef): string {
  switch (type.kind) {
    case "string":
      return ' = ""';
    case "array":
    case "map":
      return " = []";
    default:
      return "";
  }
}
