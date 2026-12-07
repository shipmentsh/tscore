// The way to a debug app on an iPhone or iPad that's plugged in: usbmuxd connects to a port the app listens on. Each
// connection starts with a line that says what it's for, as hosts/swift/Sources/TSCore/Dev/Cable.swift reads it.
import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { cores } from "./state.ts";
import { message, messageIn, openTo, usbmuxd, valueIn } from "./usbmuxd.ts";

/** Gives the app on each phone, as it's plugged in, a way to tscore dev on this port and to this Mac's localhost. */
export function reachPhones(phonePort: number, folder: string, port: number) {
  if (process.platform !== "darwin") return;
  const phones = new Map<number, AbortController>();
  const socket = connect(usbmuxd, () => socket.write(message({ MessageType: "Listen" })));
  let received: Buffer = Buffer.alloc(0);
  socket.on("data", read);
  socket.on("error", () => {});
  socket.on("close", closed);

  function read(data: Buffer) {
    received = Buffer.concat([received, data]);
    for (let next = messageIn(received); next; next = messageIn(received)) {
      received = next.rest;
      changed(next.text);
    }
  }

  function closed() {
    for (const phone of phones.values()) phone.abort();
    setTimeout(() => reachPhones(phonePort, folder, port), 5000);
  }

  function changed(text: string) {
    const type = valueIn(text, "MessageType");
    const id = Number(valueIn(text, "DeviceID"));
    if (type === "Attached" && valueIn(text, "ConnectionType") === "USB" && !phones.has(id)) {
      const unplugged = new AbortController();
      phones.set(id, unplugged);
      reach(id, unplugged.signal);
    } else if (type === "Detached") {
      phones.get(id)?.abort();
      phones.delete(id);
    }
  }

  function reach(phone: number, unplugged: AbortSignal) {
    const open = () => openTo(phone, phonePort);
    void keep(open, unplugged, { core: folder }, (socket, line) => {
      const core = connect({ host: "127.0.0.1", port });
      core.write(`${line}\n`);
      join(socket, core);
      return new Promise<void>((resolve) => core.on("close", () => resolve()));
    });
    void keep(open, unplugged, { local: folder }, (socket, line) => {
      const { port } = JSON.parse(line) as { port: number };
      if (cores.ports.includes(port)) join(socket, connect({ host: "localhost", port }));
      else socket.destroy();
    });
  }
}

/** Keeps one connection of a kind waiting in the app, which sends a line when it uses it. */
async function keep(
  open: () => Promise<Socket | undefined>,
  unplugged: AbortSignal,
  hello: object,
  use: (socket: Socket, line: string) => void | Promise<void>,
) {
  let wait = 200;
  while (!unplugged.aborted) {
    const socket = await open();
    socket?.write(`${JSON.stringify(hello)}\n`);
    const line = socket && (await firstLine(socket, unplugged));
    // The app isn't running, or is another one: ask again, less often the longer it stays away.
    if (line === undefined) {
      await sleep(wait, undefined, { signal: unplugged }).catch(() => {});
      wait = Math.min(wait * 2, 1600);
      continue;
    }
    wait = 200;
    try {
      await use(socket!, line);
    } catch {
      socket!.destroy();
    }
  }
}

function join(one: Socket, other: Socket) {
  for (const [from, to] of [
    [one, other],
    [other, one],
  ] as const) {
    from.setNoDelay(true);
    from.on("error", () => {});
    from.on("close", () => to.destroySoon());
    from.pipe(to);
  }
}

function firstLine(socket: Socket, unplugged: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    let received = Buffer.alloc(0);
    const finish = (line: string | undefined) => {
      socket.off("data", read);
      socket.off("close", closed);
      unplugged.removeEventListener("abort", aborted);
      resolve(line);
    };
    const closed = () => finish(undefined);
    const aborted = () => {
      socket.destroy();
      finish(undefined);
    };
    const read = (data: Buffer) => {
      received = Buffer.concat([received, data]);
      const end = received.indexOf(10);
      if (end < 0) return;
      socket.pause();
      if (received.length > end + 1) socket.unshift(received.subarray(end + 1));
      finish(received.toString("utf8", 0, end));
    };
    if (unplugged.aborted) return aborted();
    unplugged.addEventListener("abort", aborted, { once: true });
    socket.on("data", read).on("close", closed).resume();
  });
}
