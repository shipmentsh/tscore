/**
 * crypto and performance as values, for code that tests for their members before calling them. A library build
 * refuses the built-in objects as values, since they reach crypto.subtle and the event loop; direct calls are its own.
 */
export const crypto = {
  getRandomValues: (array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
    globalThis.crypto.getRandomValues(array),
  randomUUID: (): string => globalThis.crypto.randomUUID(),
};

export const performance = {
  now: (): number => globalThis.performance.now(),
};
