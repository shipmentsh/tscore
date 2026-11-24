// The way to a debug app on an iPhone or iPad that's plugged in: usbmuxd, macOS's own service, connects to a port the app
// listens on. Each connection starts with a line that says what it's for, as hosts/swift's Cable.swift reads it.
import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const usbmuxd = process.env.USBMUXD_SOCKET_ADDRESS?.replace(/^UNIX:/, "") ?? "/var/run/usbmuxd";
const plistMessage = 8;
const headerSize = 16;

/** Gives the app on each phone, as it's plugged in, a way to tscore dev on this port and to this Mac's localhost. */
export function reachPhones(phonePort: number, folder: string, port: number) {
  if (process.platform !== "darwin") return;
  const phones = new Map<number, AbortController>();
  const socket = connect(usbmuxd, () => socket.write(message({ MessageType: "Listen" })));
  let received = Buffer.alloc(0);
  socket.on("data", (data: Buffer) => {
    received = Buffer.concat([received, data]);
    for (let text = nextIn(); text !== undefined; text = nextIn()) changed(text);
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    for (const phone of phones.values()) phone.abort();
    setTimeout(() => reachPhones(phonePort, folder, port), 5000);
  });

  function nextIn(): string | undefined {
    if (received.length < headerSize) return;
    const size = received.readUInt32LE(0);
    if (received.length < size) return;
    const text = received.toString("utf8", headerSize, size);
    received = received.subarray(size);
    return text;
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
    void keep(open, unplugged, { local: folder }, (socket, line) =>
      join(
        socket,
        connect({ host: "localhost", port: (JSON.parse(line) as { port: number }).port }),
      ),
    );
  }
}

/** Keeps one connection of a kind waiting in the app, which sends a line when it uses it. */
async function keep(
  open: () => Promise<Socket | undefined>,
  unplugged: AbortSignal,
  hello: object,
  use: (socket: Socket, line: string) => void | Promise<void>,
) {
  while (!unplugged.aborted) {
    const socket = await open();
    socket?.write(`${JSON.stringify(hello)}\n`);
    const line = socket && (await firstLine(socket));
    // The app isn't running, or is another one.
    if (line === undefined) await sleep(200);
    else await use(socket!, line);
  }
}

/** Connects to a port on a phone. usbmuxd answers once, and from there the socket is the phone's. */
function openTo(phone: number, port: number): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const socket = connect(usbmuxd, () =>
      socket.write(
        // The port's two bytes are the network's way around.
        message({
          MessageType: "Connect",
          DeviceID: phone,
          PortNumber: ((port & 0xff) << 8) | (port >> 8),
        }),
      ),
    );
    let received = Buffer.alloc(0);
    const read = (data: Buffer) => {
      received = Buffer.concat([received, data]);
      if (received.length < headerSize) return;
      const size = received.readUInt32LE(0);
      if (received.length < size) return;
      socket.off("data", read);
      socket.pause();
      if (valueIn(received.toString("utf8", headerSize, size), "Number") !== "0")
        return void socket.destroy();
      if (received.length > size) socket.unshift(received.subarray(size));
      resolve(socket);
    };
    socket.on("data", read);
    socket.on("error", () => {});
    socket.on("close", () => resolve(undefined));
  });
}

/** usbmuxd's message: its size, version 1, that it's a plist, a tag, and the plist. */
function message(values: Record<string, string | number>): Buffer {
  const all = {
    ...values,
    ClientVersionString: "tscore",
    ProgName: "tscore",
    kLibUSBMuxVersion: 3,
  };
  const items = Object.entries(all).map(([key, value]) => {
    const type = typeof value === "number" ? "integer" : "string";
    return `<key>${key}</key><${type}>${value}</${type}>`;
  });
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${items.join("")}</dict></plist>`;
  const header = Buffer.alloc(headerSize);
  for (const [i, value] of [headerSize + Buffer.byteLength(text), 1, plistMessage, 1].entries())
    header.writeUInt32LE(value, i * 4);
  return Buffer.concat([header, Buffer.from(text)]);
}

const valueIn = (plist: string, key: string) =>
  new RegExp(`<key>${key}</key>\\s*<\\w+>([^<]*)<`).exec(plist)?.[1];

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

function firstLine(socket: Socket): Promise<string | undefined> {
  return new Promise((resolve) => {
    let received = Buffer.alloc(0);
    const read = (data: Buffer) => {
      received = Buffer.concat([received, data]);
      const end = received.indexOf(10);
      if (end < 0) return;
      socket.off("data", read);
      socket.pause();
      if (received.length > end + 1) socket.unshift(received.subarray(end + 1));
      resolve(received.toString("utf8", 0, end));
    };
    socket.on("data", read).resume();
    socket.on("close", () => resolve(undefined));
  });
}
