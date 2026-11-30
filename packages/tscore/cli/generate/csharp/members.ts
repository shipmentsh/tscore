// What the core's class and each screen model's have: values, events, actions with their statuses, and the receiver.
import type { Fn, Value } from "../../surface/types.ts";
import { type Holder, pascal, valueType } from "../language.ts";
import { args, comment, field, param, typeName, zero } from "./names.ts";

/** A holder's values as properties, its events, and its actions with their statuses. */
export function members(holder: Holder, model: string): string {
  const events = holder.events.map(
    (value) =>
      `${comment(value.docs, "  ")}  public CoreEvents<${typeName(value.type)}> ${pascal(value.name)} { get; } = new();`,
  );
  return [
    "  public event PropertyChangedEventHandler? PropertyChanged;",
    "  private readonly Engine engine;",
    ...holder.values.map((value) => valueProperty(value, model)),
    ...events,
    ...holder.functions.map((fn) => action(fn, model)),
  ].join("\n\n");
}

function valueProperty(value: Value, model: string): string {
  const type = typeName(valueType(value.type));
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
}

/** An action: an async method, and its status beside it. */
function action(fn: Fn, model: string): string {
  const call = `await engine.CallAsync("${fn.name}", ${args(fn.params)}, ${model})`;
  const status = `${pascal(fn.name)}Status`;
  const head = `public Task${fn.returns === null ? "" : `<${typeName(fn.returns)}>`} ${pascal(fn.name)}Async(${fn.params.map(param).join(", ")})`;
  const body =
    fn.returns === null
      ? `async () => { ${call}; }`
      : `async () => Decode<${typeName(fn.returns)}>(${call})`;
  return `  /// <summary>Whether ${pascal(fn.name)}Async is running, and how its last call failed.</summary>
  public ActionStatus ${status} { get; } = new();

${comment(fn.docs, "  ")}  ${head} => ${status}.Track(${body});`;
}

/** What the core and each model share: reading values, and raising PropertyChanged. */
export function common(holder: Holder, json: string): string {
  const cases = [
    ...holder.values.map((value) => {
      const guard = value.role === "input" ? ` when ${field(value.name)}Sync.Accepts(echo)` : "";
      return `        case (Engine.ValueKind.State, "${value.name}")${guard}:\n          ${field(value.name)} = Decode<${typeName(valueType(value.type))}>(value);\n          Changed("${pascal(value.name)}");\n          break;`;
    }),
    ...holder.events.map(
      (value) =>
        `        case (Engine.ValueKind.Event, "${value.name}"):\n          ${pascal(value.name)}.Send(Decode<${typeName(value.type)}>(value));\n          break;`,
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
