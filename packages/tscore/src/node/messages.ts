/** A message the core sends its host. */
export type CoreMessage = {
  op: string;
  id?: number;
  name?: string;
  value?: string;
  error?: { name: string; message: string; code: string; stack: string };
  ms?: number;
  /** The screen model a state or event belongs to. */
  model?: number;
  target?: number;
  url?: string;
  method?: string;
  headers?: [string, string][];
  body?: string | null;
  protocols?: string[];
  socket?: number;
  data?: string;
  code?: number;
  reason?: string;
  path?: string;
  db?: number;
  sql?: string;
  params?: (string | number | null | { bytes: string })[];
  bytes?: string;
  level?: string;
  message?: string;
  args?: string;
  stream?: boolean;
};

export type NodeHostOptions = {
  /** The grants the core exports. Without them, every request is allowed. */
  grants?: string[];
  /** Where app:/ paths, secrets and key-value files live. Without it, SQLite is in memory and the rest too. */
  storage?: string;
  /** Each reply, failure, state and event the core sends, and each line it logs. */
  onMessage?: (message: CoreMessage) => void;
  /** The core's receive, when the core was loaded apart from this module, as tscore dev --core loads its staged entry. */
  receive?: (json: string) => void;
  /** Answers native interface calls, by "interface.method". Unanswered calls wait in waiting(). */
  natives?: Map<string, NativeAnswer>;
  /** Fetches answered by URL prefix, the longest first; any other fetch goes to the network. */
  fetches?: Map<string, FetchStub>;
};

export type NativeAnswer = (...args: unknown[]) => unknown;

export type FetchStub =
  | {
      status?: number;
      json?: unknown;
      body?: string;
      bytes?: Uint8Array;
      headers?: Record<string, string>;
    }
  | { fail: string; message?: string };

/** A native call no answer was set up for, waiting for the test. */
export type WaitingNative = {
  name: string;
  args: unknown[];
  answer(value?: unknown): void;
  fail(code: string, message?: string): void;
  push(value: unknown): void;
  end(): void;
};

/** How the host answers a request of the core's: once, or with more to come. */
export type Answer = (id: number, ok: boolean, value: string, more?: boolean) => void;

/** An error's message, for a failed answer. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
