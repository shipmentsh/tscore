import { events, state } from "tscore";
import { secrets, sqlite } from "tscore/native";

export const grants = [
  "net.fetch https://example.com",
  "net.websocket ws://localhost:3600", // development
  "sqlite.open app:/data/hello.db",
  "secret.keep token",
];

export type Message = { id: string; text: string; at: number };

export type Greeting = {
  text: string;
  /** HTTP status of a request to example.com, to show fetch works. */
  status: number;
  tookMs: number;
};

export type Launches = { count: number; first: number };

/** What the server's WebSocket has said, newest first. */
export const messages = state<Message[]>([], {
  sample: [{ id: "1", text: "Hello from the server", at: 1762000000000 }],
});

export const connected = state(false, { sample: true });

/** How many times the app has started, counted in SQLite once per start so it survives relaunching. */
export const launches = state<Launches | undefined>(undefined, {
  sample: { count: 3, first: 1762000000000 },
});

/** Each greeting, as it's made. */
export const greeted = events<Greeting>();

let socket: WebSocket | null = null;

/** Says hello after a short wait and a request to example.com. */
export async function greet(name: string): Promise<Greeting> {
  const started = Date.now();
  if (name.trim() === "") throw new Error("Type a name first");
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  const response = await fetch("https://example.com/");
  const greeting = {
    text: `Hello, ${name.trim()}`,
    status: response.status,
    tookMs: Date.now() - started,
  };
  greeted.emit(greeting);
  return greeting;
}

async function countLaunch() {
  const db = await sqlite.open("app:/data/hello.db");
  await db.exec("create table if not exists launches (at integer not null)");
  await db.run("insert into launches (at) values (?)", [Date.now()]);
  const row = await db.get("select count(*) as count, min(at) as first from launches");
  await db.close();
  launches.set({ count: Number(row?.count ?? 0), first: Number(row?.first ?? 0) });
}

countLaunch().catch((error: unknown) => console.error(error));

/** Keeps a token in the system's secret store: the Keychain, Android Keystore, Credential Locker or Secret Service. */
export async function saveToken(token: string): Promise<void> {
  await secrets.set("token", token);
}

export async function token(): Promise<string | undefined> {
  return (await secrets.get("token")) ?? undefined;
}

/** Listens to the server's WebSocket and keeps the last 50 messages. */
export async function connect(url: string): Promise<void> {
  socket?.close();
  const next = new WebSocket(url);
  next.onopen = () => connected.set(true);
  next.onclose = () => connected.set(false);
  next.onmessage = (event) => {
    const message = { id: crypto.randomUUID(), text: event.data, at: Date.now() };
    messages.set([message, ...messages.get()].slice(0, 50));
  };
  socket = next;
}

export async function say(text: string): Promise<void> {
  if (socket === null) throw new Error("Connect first");
  socket.send(text);
}

export async function fail(): Promise<void> {
  throw new Error("This error comes from core/index.ts");
}
