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

export const grants = ["net.fetch https://example.com/api", "net.fetch http://127.0.0.1:47813"];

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
  return `${first} ${second} ${third} ${retried} ${seen.join(",")} ${collected ? "collected" : "kept"}`;
}
