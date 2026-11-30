import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { CoreMessage } from "./messages.ts";

/** Secrets and key-value files: in memory, or as files under storage. */
export class Stored {
  private memory = new Map<string, string>();
  private storage: string | undefined;

  constructor(storage: string | undefined) {
    this.storage = storage;
  }

  /** Runs a get, set or delete in a folder, and gives its answer. */
  run(folder: string, message: CoreMessage): string {
    const key = `${folder}/${encodeURIComponent(message.name ?? "")}`;
    const file = this.storage ? join(this.storage, key) : null;
    if (message.op.endsWith(".get"))
      return JSON.stringify(file ? read(file) : (this.memory.get(key) ?? null));
    if (message.op.endsWith(".set")) {
      if (file) write(file, message.value ?? "");
      else this.memory.set(key, message.value ?? "");
    } else if (file) rmSync(file, { force: true });
    else this.memory.delete(key);
    return "null";
  }
}

function read(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function write(file: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
}
