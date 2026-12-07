// Where apps connect, and tscore state and tscore call ask: each connection's first line says which it is.
import { createServer, type Socket } from "node:net";

import { reloadFolder } from "../reach.ts";
import { attach } from "./attach.ts";
import { reachPhones } from "./cable.ts";
import { toCore } from "./core.ts";
import type { App, Ask, Reply } from "./messages.ts";
import { cores, start, tell } from "./state.ts";

/** Listens on the core's own port, or any when that's taken, and reaches plugged-in phones from there. */
export function serve() {
  const server = createServer(opened);
  function failed(error: NodeJS.ErrnoException) {
    if (error.code !== "EADDRINUSE") throw error;
    server.listen({ port: 0, host: "127.0.0.1" });
  }
  function listening() {
    const address = server.address();
    if (!address || typeof address !== "object") return;
    tell({ type: "listening", port: address.port });
    reachPhones(start.port, reloadFolder(start), address.port);
  }
  server.on("error", failed);
  server.on("listening", listening);
  server.listen({ port: start.port, host: "127.0.0.1" });
}

function opened(socket: Socket) {
  socket.setNoDelay(true);
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  let first = "";
  const read = (data: string) => {
    first += data;
    const end = first.indexOf("\n");
    if (end < 0 && first.length < 65536) return;
    socket.off("data", read);
    // Lines sent with the first wait for attach, which reads them once it listens.
    socket.pause();
    if (end >= 0 && end < first.length - 1) socket.unshift(first.slice(end + 1));
    const request = requestIn(first.slice(0, Math.max(end, 0)));
    if (request?.attach) void attach(request.attach, socket);
    else if (request?.ask)
      void ask(request.ask).then((reply) => socket.end(`${JSON.stringify(reply)}\n`));
    else socket.destroy();
  };
  socket.on("data", read);
}

function requestIn(line: string): { attach?: App; ask?: Ask } | undefined {
  try {
    return JSON.parse(line) as { attach?: App; ask?: Ask };
  } catch {}
}

let lastAsked = -1;

/** Calls the core of the app that connected last, as tscore state and tscore call ask. */
async function ask({ call, args, model, android, token }: Ask): Promise<Reply> {
  const connection = [...cores.connections]
    .filter(({ app }) => (app.platform === "android") === android)
    .at(-1);
  if (!connection) {
    const other = [...cores.connections].some(
      ({ app }) => (app.platform === "android") !== android,
    );
    const hint = other ? `: ${android ? "leave out" : "pass"} --android for the one that is` : "";
    return {
      ok: false,
      code: "offline",
      message: `no ${android ? "Android " : ""}debug app is connected to tscore dev${hint}`,
    };
  }
  const { core } = connection;
  const id = --lastAsked;
  return new Promise((resolve) => {
    core.asked.set(id, resolve);
    // The core checks the token, as a debug build's control port has it do.
    const line = JSON.stringify({ call, args, model, token });
    toCore(core, [JSON.stringify({ id, call: "tscore.control", args: JSON.stringify([line]) })]);
  });
}
