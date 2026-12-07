import { join } from "node:path";

// The runtime under a real core: the kitchen fixture, staged as tscore build stages it, with its generated entry and native forwarders.
import { beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { loadProject } from "../cli/build/project.ts";
import { stage } from "../cli/build/stage/index.ts";
import { Stream } from "../src/events.ts";
import { receive } from "../src/host/receive.ts";
import { derived, expose, onCleanup, state, system } from "../src/index.ts";
import { files, kv, sqlite } from "../src/native.ts";
import {
  answerFetch,
  answerNative,
  clock,
  expectNoFailures,
  host,
  nextNative,
  reset,
  setOnline,
} from "../src/testing.ts";
import { clearTimeout, fetch, setInterval, setTimeout } from "../src/web.ts";

/** What every host answers the kitchen's crypto check with. */
const CRYPTO =
  "sha ok ok ok ok | hmac ok true false 128 | gcm ok hello OperationError | pbkdf2 ok | hkdf ok AES-GCM | ecdsa true true false true ok ok | ecdh ok ok true | ed25519 ok true true ok | x25519 ok | rsa ok true true true | jose ok true true";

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

test("a screen model's cleanups run when it's released, and onCleanup outside one throws", () => {
  const ended: string[] = [];
  expose.model("watching", () => {
    onCleanup(() => ended.push("watch"));
    return [];
  });
  const id = host.open("watching");
  expect(ended).toEqual([]);
  host.release(id);
  expect(ended).toEqual(["watch"]);
  expect(() => onCleanup(() => {})).toThrow("while a screen model opens");
});

test("a database closed in Node doesn't take another's handle", async () => {
  const first = await clock.run(sqlite.open("app:/data/a.db"));
  const second = await clock.run(sqlite.open("app:/data/b.db"));
  await clock.run(second.exec("create table t (n integer); insert into t values (2)"));
  await clock.run(first.close());
  await clock.run(sqlite.open("app:/data/c.db"));
  expect(await clock.run(second.get("select n from t"))).toEqual({ n: 2 });
});

test("kv keeps strings under any key, lists them, and clears them", async () => {
  await clock.run(kv.setMany({ "theme/dark": "1", "a b": "2" }));
  await clock.run(kv.setItem("é", "3"));
  expect(await clock.run(kv.getAllKeys())).toEqual(["a b", "theme/dark", "é"]);
  expect(await clock.run(kv.getMany(["a b", "missing"]))).toEqual({ "a b": "2", missing: null });
  await clock.run(kv.removeItem("é"));
  expect(await clock.run(kv.getItem("é"))).toBeNull();
  await clock.run(kv.clear());
  expect(await clock.run(kv.getAllKeys())).toEqual([]);
});

test("a database keeps bytes as blobs", async () => {
  const db = await clock.run(sqlite.open("app:/data/blobs.db"));
  await clock.run(db.exec("create table b (data blob)"));
  await clock.run(db.run("insert into b values (?)", [new Uint8Array([0, 1, 254, 255])]));
  const row = await clock.run(db.get("select data, length(data) as n from b"));
  expect(row).toEqual({ data: new Uint8Array([0, 1, 254, 255]), n: 4 });
  await clock.run(db.close());
});

test("onChange runs once per turn after writes, its own or another tab's", async () => {
  const db = await clock.run(sqlite.open("app:/data/watched.db"));
  const same = await clock.run(sqlite.open("app:/data/watched.db"));
  let changes = 0;
  const stop = db.onChange(() => changes++);
  await clock.run(db.exec("create table t (n integer)"));
  expect(changes).toBe(1);
  // Both handles reach one database, as on a device.
  await clock.run(same.exec("create table if not exists t (n integer)"));
  expect(changes).toBe(2);
  await clock.run(
    Promise.all([db.run("insert into t values (1)"), same.run("insert into t values (2)")]),
  );
  expect(changes).toBe(3);
  await clock.run(db.all("select n from t"));
  await clock.run(db.run("select count(*) from t"));
  expect(changes).toBe(3);
  await clock.run(db.all("delete from t where n = 1 returning n"));
  expect(changes).toBe(4);
  receive(JSON.stringify({ id: -1, changed: "app:/data/watched.db" }));
  receive(JSON.stringify({ id: -1, changed: "app:/data/other.db" }));
  await clock.run(Promise.resolve());
  expect(changes).toBe(5);
  stop();
  await clock.run(db.run("insert into t values (3)"));
  expect(changes).toBe(5);
  same.onChange(() => changes++);
  await clock.run(same.close());
  await clock.run(db.run("insert into t values (4)"));
  expect(changes).toBe(5);
  await clock.run(db.close());
});

test("files are written, read, listed and deleted with their folders", async () => {
  await clock.run(files.write("app:/photos/a/1.jpg", new Uint8Array([255, 216, 0])));
  await clock.run(files.write("app:/photos/note.txt", "héllo"));
  expect(await clock.run(files.read("app:/photos/a/1.jpg"))).toEqual(new Uint8Array([255, 216, 0]));
  expect(await clock.run(files.readText("app:/photos/note.txt"))).toBe("héllo");
  expect(await clock.run(files.list("app:/photos"))).toEqual(["a", "note.txt"]);
  await clock.run(files.delete("app:/photos/a"));
  expect(await clock.run(files.read("app:/photos/a/1.jpg"))).toBeNull();
  expect(await clock.run(files.list("app:/photos"))).toEqual(["note.txt"]);
  await clock.run(files.delete("app:/photos"));
});

test("a fetch's body can be bytes either way", async () => {
  answerFetch("https://example.com/api/image", { bytes: new Uint8Array([137, 80, 78, 71, 255]) });
  const response = await clock.run(
    fetch("https://example.com/api/image", { method: "POST", body: new Uint8Array([1, 2]) }),
  );
  expect(await clock.run(response.bytes())).toEqual(new Uint8Array([137, 80, 78, 71, 255]));
});

test("the core knows the platform it runs on", () => {
  expect(system.platform.get()).toBe("node");
  expect(system.timeZone.get()).not.toBe("");
});

test("the kitchen's storage check, as each native host runs it", async () => {
  const answer = JSON.parse(await clock.run(host.call("storage"))) as string;
  // The test host has no grants, so the last check reads where a host with them refuses.
  expect(answer).toBe(
    'a b,theme/dark,é% | {"a b":"2","missing":null} | null | 0 | 0.1.254.255 2 4 | 255.216.0.128 | hello again | a,note.txt | null | note.txt | 0 | read',
  );
  expect(JSON.parse(await clock.run(host.call("platform")))).toBe("node told");
});

test("the kitchen's crypto check, as each native host runs it", async () => {
  const answer = JSON.parse(await clock.run(host.call("cryptography"))) as string;
  expect(answer).toBe(CRYPTO);
});

test("a stream's onEnd runs even when added after the end", () => {
  const stream = new Stream<number>();
  let ended = 0;
  stream.start(() => {});
  stream.onEnd(() => ended++);
  stream.end();
  stream.onEnd(() => ended++);
  expect(ended).toBe(2);
});
