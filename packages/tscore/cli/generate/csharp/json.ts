import type { Surface, TypeRef } from "../../surface/types.ts";
import { coreHolder, type Holder, valueType } from "../language.ts";
import { typeName } from "./names.ts";

/** The JSON source generator's context, with every type that crosses. */
export function jsonContext(surface: Surface, json: string): string {
  return `/// <summary>Values are read strictly: a missing field, a wrong type or an unknown field fails, and the last good value stays.</summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true, AllowOutOfOrderMetadataProperties = true)]
${crossing(surface)
  .map((type) => `[JsonSerializable(typeof(${type}))]`)
  .join("\n")}
internal sealed partial class ${json} : JsonSerializerContext
{
  /// <summary>Escapes only what JSON needs, so quotes and non-ASCII text stay short: the core reads it, not a browser.</summary>
  private static ${json} Wire => field ??= new(new JsonSerializerOptions(Default.Options) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });

  internal static JsonTypeInfo<T> Info<T>() => (JsonTypeInfo<T>)Wire.GetTypeInfo(typeof(T))!;
}`;
}

/** Every type that crosses, each as typeof names it, in the order they're first used. */
function crossing(surface: Surface): string[] {
  const enums = new Set(
    surface.types.filter((type) => type.kind === "enum").map((type) => type.name),
  );
  const used = new Set<string>();
  const use = (type: TypeRef) => {
    used.add(typeofName(type, enums));
    if (type.kind === "array" || type.kind === "map" || type.kind === "optional") use(type.of);
  };
  const useCall = (params: TypeRef[], returns: TypeRef | null) => {
    params.forEach(use);
    if (returns) use(returns);
  };
  const useHolder = (holder: Holder) => {
    for (const fn of holder.functions)
      useCall(
        fn.params.map((p) => p.type),
        fn.returns,
      );
    holder.values.forEach((value) => use(valueType(value.type)));
    holder.events.forEach((value) => use(value.type));
  };
  useHolder(coreHolder(surface));
  for (const model of surface.models) {
    useHolder(model);
    model.params.forEach((p) => use(p.type));
  }
  for (const method of surface.natives.flatMap((native) => native.methods))
    useCall(
      method.params.map((p) => p.type),
      method.returns,
    );
  for (const type of surface.types) use({ kind: "named", name: type.name });
  use({ kind: "string" });
  return [...used];
}

/** The type as typeof takes it: Nullable<T> for optional numbers, booleans and enums, no ? on reference types. */
function typeofName(type: TypeRef, enums: Set<string>): string {
  switch (type.kind) {
    case "array":
      return `List<${typeofName(type.of, enums)}>`;
    case "map":
      return `Dictionary<string, ${typeofName(type.of, enums)}>`;
    case "optional": {
      const value =
        ["number", "int", "boolean"].includes(type.of.kind) ||
        (type.of.kind === "named" && enums.has(type.of.name));
      return `${typeofName(type.of, enums)}${value ? "?" : ""}`;
    }
    default:
      return typeName(type);
  }
}
