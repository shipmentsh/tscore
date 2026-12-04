import { whileOpening } from "./derived.ts";
import { controlWith } from "./host/call.ts";
import { describe } from "./host/dump.ts";
import { sendValue } from "./host/send.ts";
import {
  serveCall,
  serveInput,
  serveModel,
  serveOpen,
  serveRestore,
  type Calls,
  type Part,
} from "./host/serve.ts";
import type { Listener } from "./state.ts";

type Watch = (listener: Listener) => () => void;

/** @internal Used by the entry the CLI generates. */
export const expose = {
  call(
    name: string,
    run: (args: string) => Promise<string>,
    calls: Calls,
    replay: boolean = false,
  ): void {
    serveCall(name, run, calls, replay);
  },
  state(name: string, watch: Watch, restore: (json: string) => void): void {
    watch((json, echo) => sendValue("state", 0, name, json, echo));
    serveRestore(name, restore);
  },
  input(name: string, watch: Watch, set: (json: string, echo: number) => void): void {
    watch((json, echo) => sendValue("state", 0, name, json, echo));
    serveInput(name, set);
    serveRestore(name, (json) => set(json, 0));
  },
  events(name: string, watch: Watch): void {
    watch((json) => sendValue("event", 0, name, json, 0));
  },
  /** A screen model: open makes one and lists its parts. The app picks its id, and releases it when the screen goes. */
  model(name: string, open: (args: string) => Part[]): void {
    serveOpen(name, (id, args) => openModel(name, open, id, args));
  },
  /** Debug builds: the token tscore state and tscore call bring, as tscore wrote it to .tscore/control-token. */
  control(token: string): void {
    controlWith(token);
  },
  /** What tscore state hides and lists: private values, and the ones kept natively. */
  describe(values: { private: string[]; kept: string[] }): void {
    describe(values.private, values.kept);
  },
};

/** Makes a screen model and watches its values. If making it fails, what it started stops. */
function openModel(name: string, open: (args: string) => Part[], id: number, args: string): void {
  const opened = whileOpening(() => open(args));
  const stops: (() => void)[] = [];
  try {
    for (const part of opened.value) {
      const watch = part.watch;
      if (watch === null) continue;
      const kind = part.events ? "event" : "state";
      stops.push(watch((json, echo) => sendValue(kind, id, part.name, json, echo)));
    }
    stops.push(...opened.made);
    serveModel(id, name, opened.value, stops);
  } catch (error) {
    for (const stop of stops) stop();
    for (const stop of opened.made) stop();
    throw error;
  }
}
