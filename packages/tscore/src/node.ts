// A host in Node, for tscore dev --core and the core's tests: it answers the core's requests with Node's own fetch,
// WebSocket, timers and node:sqlite, and keeps secrets and key-value files in a folder.
import { NodeHost } from "./node/host.ts";
import type { CoreMessage, NodeHostOptions } from "./node/messages.ts";

export { NodeHost } from "./node/host.ts";
export type {
  CoreMessage,
  FetchStub,
  NativeAnswer,
  NodeHostOptions,
  WaitingNative,
} from "./node/messages.ts";

declare global {
  var send: (message: string) => void;
}

/** Installs the host as the core's send. Calls go in with call(). */
export function startNodeHost(options: NodeHostOptions = {}): NodeHost {
  const host = new NodeHost(options);
  globalThis.send = (message) => host.handle(JSON.parse(message) as CoreMessage);
  return host;
}
