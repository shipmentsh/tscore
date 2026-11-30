import type { Model } from "../../surface/types.ts";
import { common, members } from "./members.ts";
import { comment } from "./names.ts";

/** A screen model: it opens in the core when made, and closes when disposed. */
export function modelClass(model: Model, json: string): string {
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
