import { join } from "node:path";

// The runtime under a real core: the kitchen fixture, staged as tscore build stages it, with its generated entry and native forwarders.
import { beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { check } from "../cli/build/check.ts";
import { loadProject } from "../cli/build/project.ts";
import { stage } from "../cli/build/stage/index.ts";
import { fromBase64, toBase64 } from "../src/bytes.ts";
import { Stream } from "../src/events.ts";
import { appSegments } from "../src/host/paths.ts";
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
  openModel,
  release,
  reset,
  setOnline,
} from "../src/testing.ts";
import { clearTimeout, fetch, Request, setInterval, setTimeout } from "../src/web.ts";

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

test("a test opens a screen model, and releases it or leaves it to reset", () => {
  const ended: string[] = [];
  const title = state("Oat milk");
  const screen = (name: string) => {
    onCleanup(() => ended.push(name));
    return { shown: derived(() => title.get().toUpperCase()) };
  };
  const first = openModel(screen, "first");
  openModel(screen, "second");
  expect(first.shown.get()).toBe("OAT MILK");
  release(first);
  expect(ended).toEqual(["first"]);
  reset();
  expect(ended).toEqual(["first", "second"]);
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

test("a derived value refreshes once, after what it reads, even when what it reads changes", () => {
  const flag = state(false);
  const a = state(1);
  const b = derived(() => (flag.get() ? a.get() * 10 : 0));
  const c = derived(() => a.get() + b.get());
  const seen: number[] = [];
  c.subscribe(() => seen.push(c.get()));
  flag.set(true);
  seen.length = 0;
  a.set(2);
  expect(seen).toEqual([22]);
});

test("a subscriber that throws doesn't keep derived values or other subscribers from hearing", () => {
  const a = state(1);
  let heard = 0;
  a.subscribe(() => {
    throw new Error("boom");
  });
  a.subscribe(() => heard++);
  const b = derived(() => a.get() * 2);
  let seen = 0;
  b.subscribe(() => seen++);
  expect(() => a.set(2)).toThrow("boom");
  expect([heard, seen, b.get()]).toEqual([1, 1, 4]);
});

test("a derived value notifies when it returns the same array changed in place", () => {
  const tick = state(0);
  const list: number[] = [];
  const d = derived(() => {
    list.push(tick.get());
    return list;
  });
  let seen = 0;
  d.subscribe(() => seen++);
  tick.set(1);
  expect(seen).toBe(1);
});

test("many derived values follow one state, and ones that read each other stop", () => {
  const a = state(0);
  const many = Array.from({ length: 10001 }, () => derived(() => a.get() + 1));
  a.set(1);
  expect(many.at(-1)!.get()).toBe(2);
  const on = state(false);
  const x: { y?: { get(): number } } = {};
  const loop = derived(() => (on.get() && x.y ? x.y.get() + 1 : 0));
  x.y = derived(() => loop.get() + 1);
  on.set(true);
  expect(host.failures.at(-1)).toContain("read each other in a cycle");
});

test("NaN set again isn't a change", () => {
  const n = state(Number.NaN);
  let seen = 0;
  n.subscribe(() => seen++);
  n.set(Number.NaN);
  expect(seen).toBe(0);
});

test("base64 round-trips every remainder and refuses what isn't base64", () => {
  for (const size of [0, 1, 2, 3, 4, 5, 1000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => (i * 131 + 17) & 255);
    expect(toBase64(data)).toBe(Buffer.from(data).toString("base64"));
    expect(fromBase64(toBase64(data))).toEqual(data);
  }
  for (const bad of ["A", "AA===", "AA=A", "!!!!", "AAA\u00e9"])
    expect(() => fromBase64(bad)).toThrow(TypeError);
});

test("an app:/ path can't hold a backslash, NUL or colon", () => {
  expect(appSegments("app:/data/notes.db")).toEqual(["data", "notes.db"]);
  for (const path of ["app:/..\\evil", "app:/a\0b", "app:/C:/win.ini"])
    expect(() => appSegments(path)).toThrow("must start with app:/");
});

test("sqlite get gives one row, or null", async () => {
  const db = await clock.run(sqlite.open("app:/data/get.db"));
  await clock.run(db.exec("create table t (n integer); insert into t values (1), (2)"));
  expect(await clock.run(db.get("select n from t order by n"))).toEqual({ n: 1 });
  expect(await clock.run(db.get("select n from t where n = ?", [9]))).toBeNull();
  await clock.run(db.close());
});

test("aborting a fetch fails it, and cancels it at the host once it's sent", async () => {
  const send = globalThis.send;
  const posted: { op: string; id?: number; target?: number }[] = [];
  globalThis.send = (message) => {
    posted.push(JSON.parse(message) as (typeof posted)[number]);
    send(message);
  };
  try {
    const early = fetch("https://example.com/api/a", { signal: AbortSignal.abort() });
    await expect(early).rejects.toMatchObject({ name: "AbortError" });
    expect(posted).toEqual([]);
    const controller = new AbortController();
    const pending = fetch("https://example.com/api/b", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(posted.at(-1)).toEqual({ op: "fetch.cancel", target: posted.at(-2)!.id });
  } finally {
    globalThis.send = send;
  }
  const signal = AbortSignal.abort();
  expect(
    new Request(new Request("https://example.com", { signal }), { signal: null }).signal,
  ).toBeNull();
});

test("tscore state hides a screen model's private values, and a control line that isn't JSON fails", async () => {
  expose.describe({ private: ["token", "vault.secret"], kept: ["notes"] });
  const secret = state("top-secret");
  const big = state("x".repeat(2500));
  const part = (name: string, value: typeof secret) => ({
    name,
    watch: value.watch.bind(value),
    set: null,
    run: null,
    calls: "parallel" as const,
    events: false,
  });
  expose.model("vault", () => [part("secret", secret), part("big", big)]);
  const id = host.open("vault");
  const dumped = JSON.parse(await clock.run(host.call("tscore.state"))) as {
    models: Record<string, { secret: unknown; big: { more: string } }>;
  };
  expect(dumped.models[`${id} vault`]).toMatchObject({
    secret: "(private)",
    big: { more: `tscore state ${id}.big` },
  });
  expect(JSON.parse(await clock.run(host.call("tscore.state", [`${id}.secret`])))).toBe(
    "(private)",
  );
  host.release(id);
  expose.describe({ private: ["token"], kept: ["notes"] });
  await expect(clock.run(host.call("tscore.control", ["not json"]))).rejects.toMatchObject({
    code: "invalid",
  });
});

test("the kitchen's TanStack Query and abort check, as each native host runs it", async () => {
  expect(JSON.parse(await clock.run(host.call("cached")))).toBe("1 1 2 retried 7 collected");
});
