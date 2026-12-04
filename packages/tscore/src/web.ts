// The web's own functions, answered by the host. The CLI imports these into each core file that uses them.
export { console } from "./web/console.ts";
export { crypto, performance } from "./web/builtins.ts";
export {
  CryptoKey,
  type AlgorithmIdentifier,
  type CryptoKeyPair,
  type JsonWebKey,
  type KeyUsage,
} from "./web/subtle.ts";
export {
  fetch,
  Request,
  Response,
  type BodyInit,
  type RequestInit,
  type ResponseInit,
} from "./web/fetch.ts";
export { Headers, type HeadersInit } from "./web/headers.ts";
export { clearInterval, clearTimeout, setInterval, setTimeout } from "./web/timers.ts";
export {
  CloseEvent,
  Event,
  MessageEvent,
  WebSocket,
  type WebSocketOptions,
} from "./web/websocket.ts";
