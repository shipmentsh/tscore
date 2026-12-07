import { QueryClient, QueryObserver } from "@tanstack/query-core";
import {
  CoreError,
  action,
  background,
  derived,
  events,
  input,
  native,
  scheduler,
  state,
  system,
  type Stream,
} from "tscore";
import { files, kv, sqlite } from "tscore/native";

import { checkCrypto } from "./crypto.ts";

export const grants = [
  "net.fetch https://example.com/api",
  "net.fetch http://127.0.0.1:47813",
  "sqlite.open app:/data/kitchen.db",
  "files.keep app:/kitchen",
];

export type Note = { id: string; title: string; done: boolean };
export type Filter = "all" | "open" | "done";

/** What a list shows: loading, empty, or rows. */
export type ListView =
  | { type: "loading" }
  | { type: "empty"; searching: boolean }
  | { type: "list"; rows: Note[]; count: number };

export type Place = { lat: number; lon: number };

/** What only the app can do. */
export interface Device {
  /** Asks for Face ID or a fingerprint. */
  unlock(reason: string): Promise<boolean>;
  vibrate(ms: number): void;
  places(): Stream<Place>;
}

const device = native<Device>("device");

export const notes = state<Note[]>([], {
  keep: true,
  sample: [{ id: "1", title: "Milk", done: false }],
});
export const token = state<string | undefined>(undefined, { private: true });
export const search = input("");
export const count = derived(() => notes.get().length);
export type Saved = { id: string };
export const saved = events<Saved>();
export const online = derived(() => system.online.get());
export const active = derived(() => system.active.get());

export const budgets = { importAll: 1000 };

export async function addNote(title: string): Promise<Note> {
  const note = { id: String(notes.get().length + 1), title, done: false };
  notes.set([...notes.get(), note]);
  saved.emit({ id: note.id });
  return note;
}

export async function importAll(titles: string[]): Promise<number> {
  for (const title of titles) {
    await addNote(title);
    await scheduler.yield();
  }
  return titles.length;
}

export const unlock = action(
  async (reason: string): Promise<boolean> => {
    const ok = await device.unlock(reason);
    if (ok) device.vibrate(20);
    return ok;
  },
  { calls: "latest" },
);

let opened = "";

/** What an app calls once as it starts, so a dev reload calls it again. */
export const open = action(
  async (name: string): Promise<void> => {
    opened = name;
  },
  { replay: true },
);

export async function openedAs(): Promise<string> {
  return opened;
}

let lastPlace: Place | undefined;

export async function watchPlaces(): Promise<void> {
  const places = device.places();
  places.on((place) => {
    lastPlace = place;
  });
}

export async function where(): Promise<Place | undefined> {
  return lastPlace;
}

background("sync", async () => {
  await addNote("from the background");
});

export function notesScreen(filter: Filter) {
  const text = input("", { sample: "Mi" });
  const chosen = input<Filter>(filter);
  const view = derived(
    (): ListView => {
      const rows = notes
        .get()
        .filter(
          (note) =>
            (chosen.get() === "all" || (chosen.get() === "done") === note.done) &&
            note.title.includes(text.get()),
        );
      if (rows.length === 0) return { type: "empty", searching: text.get() !== "" };
      return { type: "list", rows, count: rows.length };
    },
    { sample: { type: "list", rows: [{ id: "1", title: "Milk", done: false }], count: 1 } },
  );
  const canClear = derived(() => text.get() !== "");
  const cleared = events<string>();
  const clear = action(
    async () => {
      cleared.emit(text.get());
      text.set("");
    },
    { calls: "queue" },
  );
  async function add(title: string): Promise<Note> {
    return await addNote(title);
  }
  return { text, chosen, view, canClear, cleared, clear, add };
}

/** How a fetch to this URL ends before it reaches the network: "refused" outside the grants. */
export async function reach(url: string): Promise<string> {
  try {
    await fetch(url, { method: "HEAD" });
    return "sent";
  } catch (error) {
    return error instanceof CoreError ? error.code : String(error);
  }
}

const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 1000, gcTime: 50 } } });
let loads = 0;

/** TanStack Query as an app uses it: cached, invalidated, retried, observed, set and collected. */
export async function cached(): Promise<string> {
  const load = () => queries.fetchQuery({ queryKey: ["loads"], queryFn: async () => ++loads });
  const first = await load();
  const second = await load();
  await queries.invalidateQueries({ queryKey: ["loads"] });
  const third = await load();
  let tries = 0;
  async function flaky(): Promise<string> {
    if (++tries < 2) throw new Error("once");
    return "retried";
  }
  const retried = await queries.fetchQuery({
    queryKey: ["flaky"],
    queryFn: flaky,
    retry: 1,
    retryDelay: 10,
  });
  const observer = new QueryObserver<number>(queries, { queryKey: ["loads"] });
  const seen: number[] = [];
  const stop = observer.subscribe((result) => {
    if (result.data !== undefined) seen.push(result.data);
  });
  queries.setQueryData(["loads"], 7);
  stop();
  await new Promise<void>((done) => setTimeout(done, 100));
  const collected = queries.getQueryCache().find({ queryKey: ["loads"] }) === undefined;
  // Only a wrong abort shows, so each host's expected line stays the same.
  const aborted = await abortedFetches();
  return `${first} ${second} ${third} ${retried} ${seen.join(",")} ${collected ? "collected" : "kept"}${aborted}`;
}

/** The platform's AbortController stopping tscore's fetch, before it's sent and while it's out. */
async function abortedFetches(): Promise<string> {
  const early = new AbortController();
  let heard = 0;
  early.signal.addEventListener("abort", () => heard++, { once: true });
  early.abort();
  early.abort();
  const before = await fetch("https://example.com/api", { signal: early.signal }).then(
    () => "sent",
    (error: unknown) => String(error),
  );
  const late = new AbortController();
  const sent = fetch("https://example.com/api", { signal: late.signal });
  late.abort(new Error("stopped"));
  const during = await sent.then(
    () => "sent",
    (error: unknown) => String(error),
  );
  return heard === 1 && before.startsWith("AbortError") && during === "Error: stopped"
    ? ""
    : ` abort ${heard} ${before} ${during}`;
}

/** crypto.subtle against known answers: digests, HMAC, AES-GCM, PBKDF2, HKDF, ECDSA, ECDH, Ed25519, X25519 and RSA. */
export async function cryptography(): Promise<string> {
  return await checkCrypto();
}

/** The platform the host says it is, and whether it sent a locale and a time zone. */
export async function platform(): Promise<string> {
  const told = system.locale.get() !== "" && system.timeZone.get() !== "";
  return `${system.platform.get()} ${told ? "told" : "untold"}`;
}

/** kv, blobs and files as an app uses them, from a clean start, leaving nothing behind. */
export async function storage(): Promise<string> {
  const out: string[] = [];
  await kv.clear();
  await kv.setMany({ "theme/dark": "1", "a b": "2", "é%": "3" });
  out.push((await kv.getAllKeys()).join(","));
  out.push(JSON.stringify(await kv.getMany(["a b", "missing"])));
  await kv.removeItem("é%");
  out.push(String(await kv.getItem("é%")));
  await kv.clear();
  out.push(String((await kv.getAllKeys()).length));

  const db = await sqlite.open("app:/data/kitchen.db");
  let changes = 0;
  db.onChange(() => changes++);
  await db.exec("drop table if exists b; create table b (data blob, n integer)");
  await db.run("insert into b values (?, ?)", [new Uint8Array([0, 1, 254, 255]), 2]);
  const row = await db.get("select data, n, length(data) as size from b");
  await Promise.resolve();
  // Only a wrong count shows, so each host's expected line stays the same.
  if (changes !== 2) out.push(`onChange ran ${changes} times`);
  const data = row?.["data"];
  out.push(
    data instanceof Uint8Array
      ? `${data.join(".")} ${String(row?.["n"])} ${String(row?.["size"])}`
      : "no blob",
  );
  await db.close();

  await files.delete("app:/kitchen");
  await files.write("app:/kitchen/a/1.bin", new Uint8Array([255, 216, 0, 128]));
  await files.write("app:/kitchen/note.txt", "héllo");
  await files.write("app:/kitchen/note.txt", "hello again");
  out.push((await files.read("app:/kitchen/a/1.bin"))?.join(".") ?? "missing");
  out.push((await files.readText("app:/kitchen/note.txt")) ?? "missing");
  out.push((await files.list("app:/kitchen")).join(","));
  out.push(String(await files.read("app:/kitchen/none")));
  await files.delete("app:/kitchen/a");
  out.push((await files.list("app:/kitchen")).join(","));
  await files.delete("app:/kitchen");
  out.push(String((await files.list("app:/kitchen")).length));
  out.push(await refusedFile());
  return out.join(" | ");
}

async function refusedFile(): Promise<string> {
  try {
    await files.read("app:/elsewhere/x");
    return "read";
  } catch (error) {
    return error instanceof CoreError ? error.code : String(error);
  }
}
