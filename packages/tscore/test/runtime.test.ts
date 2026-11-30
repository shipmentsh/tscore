import { join } from "node:path";

// The runtime under a real core: the kitchen fixture, staged as tscore build stages it, with its generated entry and native forwarders.
import { beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { loadProject } from "../cli/build/project.ts";
import { stage } from "../cli/build/stage/index.ts";
import { derived, expose, state } from "../src/index.ts";
import { sqlite } from "../src/native.ts";
import {
  answerNative,
  clock,
  expectNoFailures,
  host,
  nextNative,
  reset,
  setOnline,
} from "../src/testing.ts";
import { clearTimeout, setInterval, setTimeout } from "../src/web.ts";

const project = loadProject(join(import.meta.dirname, "kitchen"));

beforeAll(async () => {
  const dir = stage(project, check(project), true);
  await import(join(dir, "entry.ts"));
});

beforeEach(() => reset());

const last = (name: string, model?: number) =>
  host.values
    .filter((value) => value.name === name && (value as { model?: number }).model === model)
    .at(-1);

test("a derived value follows the state it reads", async () => {
  await clock.run(host.call("addNote", ["Milk"]));
  expect(last("count")?.value).toBe("1");
  expect(last("saved")?.value).toBe('{"id":"1"}');
});

test("an input the app sets comes back once, marked as its echo", async () => {
  host.setInput("search", "mil", 0, 7);
  await clock.settle();
  const echo = last("search") as { value?: string; echo?: number };
  expect(echo.value).toBe('"mil"');
  expect(echo.echo).toBe(7);
});

test("a screen model sends its values under its id, follows its inputs, and stops when released", async () => {
  const id = host.open("notesScreen", ["all"]);
  await clock.settle();
  expect(last("canClear", id)?.value).toBe("false");
  host.setInput("text", "zzz", id, 1);
  await clock.settle();
  expect(JSON.parse(last("view", id)!.value!)).toEqual({ type: "empty", searching: true });
  expect(last("canClear", id)?.value).toBe("true");
  await clock.run(host.callModel(id, "clear"));
  expect(last("cleared", id)?.value).toBe('"zzz"');
  host.release(id);
  const before = host.values.length;
  await clock.run(host.call("addNote", ["Eggs"]));
  expect(
    host.values.slice(before).some((value) => (value as { model?: number }).model === id),
  ).toBe(false);
});

test("a latest action's older call fails as cancelled once a newer one finishes first", async () => {
  const first = expect(host.call("unlock", ["first"])).rejects.toMatchObject({ code: "cancelled" });
  const second = host.call("unlock", ["second"]);
  await clock.settle();
  const firstAsk = nextNative("device.unlock");
  const secondAsk = nextNative("device.unlock");
  expect(firstAsk.args).toEqual(["first"]);
  secondAsk.answer(true);
  firstAsk.answer(false);
  expect(await clock.run(second)).toBe("true");
  await clock.run(first);
  expect(nextNative("device.vibrate").args).toEqual([20]);
});

test("a native stream's values reach the core until it ends", async () => {
  answerNative("device.places", () => [
    { lat: 1, lon: 2 },
    { lat: 3, lon: 4 },
  ]);
  await clock.run(host.call("watchPlaces"));
  await clock.settle();
  expect(JSON.parse(await clock.run(host.call("where")))).toEqual({ lat: 3, lon: 4 });
  expectNoFailures();
});

test("a background task runs by name", async () => {
  await clock.run(host.call("tscore.background", ["sync"]));
  expect(JSON.parse(last("notes")!.value!).at(-1).title).toBe("from the background");
});

test("the core hears when the network goes away", async () => {
  setOnline(false);
  await clock.settle();
  expect(last("online")?.value).toBe("false");
  setOnline(true);
  await clock.settle();
  expect(last("online")?.value).toBe("true");
});

test("long work yields between its steps", async () => {
  expect(await clock.run(host.call("importAll", [["a", "b", "c"]]))).toBe("3");
});

test("tscore state dumps values, models, actions in flight, what the core waits on, and one value in full", async () => {
  await clock.run(host.call("addNote", ["Milk"]));
  const id = host.open("notesScreen", ["all"]);
  await clock.settle();
  const unlocking = host.call("unlock", ["slow"]);
  await clock.settle();
  const state = JSON.parse(await clock.run(host.call("tscore.state"))) as Record<string, unknown>;
  const values = state.values as { notes: { title: string }[]; count: number; token: string };
  expect(values.notes.at(-1)?.title).toBe("Milk");
  expect(values.count).toBe(values.notes.length);
  expect(values.token).toBe("(private)");
  expect(state.models).toMatchObject({ [`${id} notesScreen`]: { text: "", canClear: false } });
  expect(state.actions).toEqual([{ name: "unlock", calls: "latest", running: 1, queued: 0 }]);
  expect(state.waiting).toEqual([
    { op: "native", what: "device.unlock", forMs: expect.any(Number) },
  ]);
  expect(state.kept).toEqual(["notes"]);
  expect(JSON.parse(await clock.run(host.call("tscore.state", [`${id}.view`])))).toMatchObject({
    type: "list",
  });
  nextNative("device.unlock").answer(true);
  await clock.run(unlocking);
  host.release(id);
});

test("clearTimeout stops an interval too, as on the web", async () => {
  let ticks = 0;
  const interval = setInterval(() => ticks++, 100);
  await clock.advance(250);
  clearTimeout(interval);
  await clock.advance(1000);
  expect(ticks).toBe(2);
});

test("a callback that throws is logged, and the core keeps going", async () => {
  setTimeout(() => {
    throw new Error("boom");
  }, 10);
  await clock.advance(10);
  expect(host.failures.some((line) => line.includes("boom"))).toBe(true);
  expect(await clock.run(host.call("importAll", [[]]))).toBe("0");
});

test("a screen model that fails to open stops the derived values it made", async () => {
  const source = state(1);
  let runs = 0;
  expose.model("broken", () => {
    derived(() => {
      runs++;
      return source.get();
    });
    throw new Error("no model today");
  });
  host.open("broken");
  source.set(2);
  expect(runs).toBe(1);
  expect(host.failures).toEqual(["broken couldn't open: no model today"]);
});

test("a database closed in Node doesn't take another's handle", async () => {
  const first = await clock.run(sqlite.open("app:/data/a.db"));
  const second = await clock.run(sqlite.open("app:/data/b.db"));
  await clock.run(second.exec("create table t (n integer); insert into t values (2)"));
  await clock.run(first.close());
  await clock.run(sqlite.open("app:/data/c.db"));
  expect(await clock.run(second.get("select n from t"))).toEqual({ n: 2 });
});
