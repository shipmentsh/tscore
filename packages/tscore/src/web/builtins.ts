import { subtle } from "./subtle.ts";

export const crypto = {
  getRandomValues: (array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
    globalThis.crypto.getRandomValues(array),
  randomUUID: (): string => globalThis.crypto.randomUUID(),
  subtle,
};
export const performance = { now: (): number => globalThis.performance.now() };
