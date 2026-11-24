// What an iPhone on a cable looks like from the Mac, for tscore dev's check: a usbmuxd with one phone plugged in, whose
// port for tscore dev is a Mac app's.
import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";

export async function startUsbmuxd(folder: string, phonePort: number, appPort: number) {
  const address = join(folder, "usbmuxd");
  let connections = 0;
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (request: Buffer) => {
      const text = request.toString("utf8", 16);
      if (text.includes("<string>Listen<")) {
        socket.write(reply({ MessageType: "Result", Number: 0 }));
        socket.write(
          reply({ MessageType: "Attached", DeviceID: 7, ConnectionType: "USB", SerialNumber: "x" }),
        );
        return;
      }
      const port = Number(/PortNumber<\/key><integer>(\d+)/.exec(text)?.[1]);
      const ours = (((port & 0xff) << 8) | (port >> 8)) === phonePort && text.includes(">7<");
      if (!ours) return void socket.end(reply({ MessageType: "Result", Number: 3 }));
      const app: Socket = connect({ host: "127.0.0.1", port: appPort }, () => {
        connections += 1;
        socket.write(reply({ MessageType: "Result", Number: 0 }));
        socket.pipe(app).pipe(socket);
      });
      app.on("error", () => socket.end(reply({ MessageType: "Result", Number: 3 })));
      app.on("close", () => socket.destroySoon());
      socket.on("close", () => app.destroySoon());
    });
  });
  server.listen(address);
  await once(server, "listening");
  return { address, connections: () => connections, close: () => server.close() };
}

function reply(values: Record<string, string | number>): Buffer {
  const items = Object.entries(values).map(([key, value]) =>
    typeof value === "number"
      ? `\t<key>${key}</key>\n\t<integer>${value}</integer>\n`
      : `\t<key>${key}</key>\n\t<string>${value}</string>\n`,
  );
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${items.join("")}</dict>\n</plist>\n`;
  const header = Buffer.alloc(16);
  for (const [i, value] of [16 + Buffer.byteLength(text), 1, 8, 1].entries())
    header.writeUInt32LE(value, i * 4);
  return Buffer.concat([header, Buffer.from(text)]);
}
