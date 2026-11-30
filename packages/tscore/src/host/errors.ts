export type CoreFailure = { name: string; message: string; code: string; stack: string };

/** An error with a code from the fixed set (offline, timeout, refused, invalid, cancelled, error) or the app's own. */
export class CoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CoreError";
    this.code = code;
  }
}

export function failure(error: unknown): CoreFailure {
  if (error instanceof Error) {
    const code = error instanceof CoreError ? error.code : "error";
    return { name: error.name, message: error.message, code, stack: error.stack ?? "" };
  }
  return { name: "Error", message: String(error), code: "error", stack: "" };
}
