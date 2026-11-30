// usbmuxd, macOS's own service for devices on a cable: plist messages, each after a header of four numbers.
import { connect, type Socket } from "node:net";

export const usbmuxd =
  process.env.USBMUXD_SOCKET_ADDRESS?.replace(/^UNIX:/, "") ?? "/var/run/usbmuxd";
const plistMessage = 8;
const headerSize = 16;

/** usbmuxd's message: its size, version 1, that it's a plist, a tag, and the plist. */
export function message(values: Record<string, string | number>): Buffer {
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

/** The first message in what usbmuxd sent, and what came after it, once it's all there. */
export function messageIn(received: Buffer): { text: string; rest: Buffer } | undefined {
  if (received.length < headerSize) return;
  const size = received.readUInt32LE(0);
  if (received.length < size) return;
  return { text: received.toString("utf8", headerSize, size), rest: received.subarray(size) };
}

export const valueIn = (plist: string, key: string) =>
  new RegExp(`<key>${key}</key>\\s*<\\w+>([^<]*)<`).exec(plist)?.[1];

/** Connects to a port on a phone. usbmuxd answers once, and from there the socket is the phone's. */
export function openTo(phone: number, port: number): Promise<Socket | undefined> {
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
      const answer = messageIn(received);
      if (!answer) return;
      socket.off("data", read);
      socket.pause();
      if (valueIn(answer.text, "Number") !== "0") return void socket.destroy();
      if (answer.rest.length > 0) socket.unshift(answer.rest);
      resolve(socket);
    };
    socket.on("data", read);
    socket.on("error", () => {});
    socket.on("close", () => resolve(undefined));
  });
}
